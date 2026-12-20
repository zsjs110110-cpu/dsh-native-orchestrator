import { z } from 'zod'
import {
  CHECKPOINT_SOURCE,
  COMMAND_NAME,
  FRICTION_SOURCE,
  PLANNER_READ_ONLY_CODE,
  REVIEW_SOURCE,
  TOOL_COMPRESS,
  TOOL_HANDOFF,
  TOOL_REPLAN,
  normalizeSelection,
  parseOrchestratorCommand,
  selectionEquals,
} from './routes.js'
import { normalizeHandoffArgs } from './tool-args.js'

export const PROJECTION_KEY = 'orchestrator'
export const STATE_VERSION = 6

const routeSchema = z.union([
  z.null(),
  z.object({
    provider: z.string().min(1),
    model: z.string().min(1),
    reasoningEffort: z.string().min(1).optional(),
  }),
])

const activePlanSchema = z.union([
  z.null(),
  z.object({
    plan: z.string().min(1),
    replanTriggers: z.array(z.string()),
    skipReview: z.boolean(),
    // The compaction counter when this plan was accepted. A plan is echoed in
    // runtime context only after a later compaction may have removed the
    // orchestrator_handoff call from model history.
    epoch: z.number().int().nonnegative(),
  }),
])

const pendingCommandSchema = z.union([
  z.null(),
  z.object({
    commandId: z.string(),
    rawInput: z.string(),
  }),
])

const pendingCallSchema = z.object({
  callId: z.string(),
  name: z.enum([TOOL_HANDOFF, TOOL_REPLAN, TOOL_COMPRESS]),
  plan: z.string().optional(),
  replanTriggers: z.array(z.string()).optional(),
  skipReview: z.boolean().optional(),
})

const stateSchema = z.object({
  enabled: z.boolean(),
  planner: routeSchema,
  executor: routeSchema,
  activePlan: activePlanSchema,
  handoffCount: z.number().int().nonnegative(),
  executorStepsSinceHandoff: z.number().int().nonnegative(),
  // Scratch bit for the pure fold: set by a tool/result that belongs to an
  // Executor step, consumed and cleared at that step's end. Never part of the
  // runtime context (so it does not disturb snapshot de-duplication).
  executorStepHadToolResult: z.boolean(),
  consecutiveErrorResults: z.number().int().nonnegative(),
  reviewLatch: z.boolean(),
  frictionLatch: z.boolean(),
  checkpointLatch: z.boolean(),
  halted: z.boolean(),
  haltedMessage: z.string().nullable(),
  pending: routeSchema,
  lastUsed: routeSchema,
  pendingCommand: pendingCommandSchema,
  pendingCalls: z.array(pendingCallSchema),
  compactionEpoch: z.number().int().nonnegative(),
})

const roleSchema = z.union([z.literal('planner'), z.literal('executor'), z.null()])

const viewSchema = z.object({
  enabled: z.boolean(),
  halted: z.boolean(),
  suspended: z.boolean(),
  planner: routeSchema,
  executor: routeSchema,
  nextRole: roleSchema,
  lastRole: roleSchema,
  planPreview: z.string().nullable(),
  handoffCount: z.number().int().nonnegative(),
  maxHandoffsPerTurn: z.number().int().positive(),
  autoReview: z.boolean(),
  enforcePlannerReadOnly: z.boolean(),
  executorStepsSinceHandoff: z.number().int().nonnegative(),
  maxExecutorStepsPerHandoff: z.number().int().nonnegative(),
  returnToPlannerOnUserMessage: z.boolean(),
  consecutiveErrorResults: z.number().int().nonnegative(),
  reviewLatch: z.boolean(),
  frictionLatch: z.boolean(),
  haltedMessage: z.string().nullable(),
})

export function initialOrchestratorState() {
  return {
    enabled: false,
    planner: null,
    executor: null,
    activePlan: null,
    handoffCount: 0,
    executorStepsSinceHandoff: 0,
    executorStepHadToolResult: false,
    consecutiveErrorResults: 0,
    reviewLatch: false,
    frictionLatch: false,
    checkpointLatch: false,
    halted: false,
    haltedMessage: null,
    pending: null,
    lastUsed: null,
    pendingCommand: null,
    pendingCalls: [],
    compactionEpoch: 0,
  }
}

export function roleForSelection(state, selection) {
  if (selection == null) return null
  if (state.planner != null && selectionEquals(selection, state.planner)) return 'planner'
  if (state.executor != null && selectionEquals(selection, state.executor)) return 'executor'
  return null
}

export function nextRoleOf(state) {
  return roleForSelection(state, state.pending ?? state.lastUsed)
}

export function lastRoleOf(state) {
  return roleForSelection(state, state.lastUsed)
}

export function isOrchestratorActive(state) {
  return state.enabled && !state.halted && nextRoleOf(state) !== null
}

export function isOrchestratorSuspended(state) {
  return state.enabled && !state.halted && nextRoleOf(state) === null
}

export function planPreview(activePlan) {
  if (activePlan == null) return null
  const text = activePlan.plan.replace(/\s+/g, ' ').trim()
  return text.length > 160 ? `${text.slice(0, 159)}…` : text
}

function parseJson(text) {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isFailedToolResult(data) {
  return data?.message?.isError === true || data?.error != null
}

function isPlannerReadOnlyDenial(data) {
  return data?.error?.code === PLANNER_READ_ONLY_CODE
    || data?.error?.info?.code === PLANNER_READ_ONLY_CODE
}

/**
 * Pure fold over committed session events. It never reads outside state and
 * never performs a model switch or an injection.
 */
export function applyOrchestratorEvent(state, event) {
  if (!event || typeof event.type !== 'string') return state
  const data = event.data

  switch (event.type) {
    case 'command/run': {
      if (data?.name !== COMMAND_NAME || typeof data.commandId !== 'string') return state
      return {
        ...state,
        pendingCommand: {
          commandId: data.commandId,
          rawInput: typeof data.args === 'string' ? data.args : '',
        },
      }
    }

    case 'command/done': {
      const pending = state.pendingCommand
      if (pending == null || data?.commandId !== pending.commandId) return state
      const cleared = { ...state, pendingCommand: null }
      if (data.kind !== 'success') return cleared

      let command
      try {
        command = parseOrchestratorCommand(pending.rawInput)
      } catch {
        return cleared
      }

      if (command.action === 'on') {
        const planner = command.planner ?? state.planner
        const executor = command.executor ?? state.executor
        if (planner == null || executor == null || selectionEquals(planner, executor)) {
          return cleared
        }
        return {
          ...cleared,
          enabled: true,
          planner,
          executor,
          activePlan: null,
          handoffCount: 0,
          executorStepsSinceHandoff: 0,
          executorStepHadToolResult: false,
          consecutiveErrorResults: 0,
          reviewLatch: false,
          frictionLatch: false,
          checkpointLatch: false,
          halted: false,
          haltedMessage: null,
          pendingCalls: [],
        }
      }

      if (command.action === 'off') {
        return {
          ...cleared,
          enabled: false,
          activePlan: null,
          handoffCount: 0,
          executorStepsSinceHandoff: 0,
          executorStepHadToolResult: false,
          consecutiveErrorResults: 0,
          reviewLatch: false,
          frictionLatch: false,
          checkpointLatch: false,
          halted: false,
          haltedMessage: null,
          pendingCalls: [],
        }
      }

      return cleared
    }

    case 'model/selection': {
      const selection = normalizeSelection(data)
      if (selection == null || selectionEquals(state.pending, selection)) return state
      return { ...state, pending: selection }
    }

    case 'request/header': {
      const header = data?.header
      const config = header?.config
      if (config == null) return state
      const effort = header.adapterDefaults?.reasoningEffort === true
        ? undefined
        : config.reasoningEffort
      const observed = normalizeSelection({
        provider: config.provider,
        model: config.model,
        ...(effort == null ? {} : { reasoningEffort: effort }),
      })
      if (observed == null) return state

      let next = state
      if (!selectionEquals(state.lastUsed, observed)) next = { ...next, lastUsed: observed }
      let pending = state.pending
      if (pending != null && selectionEquals(pending, observed)) pending = null
      if (pending !== state.pending) next = { ...next, pending }
      // A real request/header carries no reliable "one step" meaning (the
      // normal tool loop reuses one header for many steps). It only marks an
      // actual switch back to Planner, which closes the current checkpoint
      // window; steps are counted from step/end in the `step/end` case below.
      if (
        next.enabled
        && !next.halted
        && roleForSelection(next, observed) === 'planner'
        && next.executorStepsSinceHandoff !== 0
      ) {
        next = { ...next, executorStepsSinceHandoff: 0 }
      }
      return next
    }

    case 'tool/call': {
      if (data == null || typeof data.callId !== 'string') return state
      let call
      if (data.name === TOOL_HANDOFF) {
        try {
          const args = normalizeHandoffArgs(parseJson(data.arguments))
          call = {
            callId: data.callId,
            name: TOOL_HANDOFF,
            plan: args.plan,
            replanTriggers: args.replanTriggers,
            skipReview: args.skipReview,
          }
        } catch {
          // 参数不合法的 handoff 仍可能产生 tool/result；保留 name，
          // 以便失败结果被排除出执行失败 streak，而不是被当成普通工具错误。
          call = { callId: data.callId, name: TOOL_HANDOFF }
        }
      } else if (data.name === TOOL_REPLAN) {
        call = { callId: data.callId, name: TOOL_REPLAN }
      } else if (data.name === TOOL_COMPRESS) {
        // A successful `compress` call (for example from billion-context) can
        // hide the handoff call in its summary without writing a DSH
        // compaction event. Remember the call so its result can advance the
        // same plan-replay epoch as native compaction.
        call = { callId: data.callId, name: TOOL_COMPRESS }
      } else {
        return state
      }
      const pendingCalls = state.pendingCalls.filter(entry => entry.callId !== data.callId)
      pendingCalls.push(call)
      return { ...state, pendingCalls }
    }

    case 'tool/result': {
      const message = data?.message
      const callId = message?.toolCallId ?? message?.source?.callId
      if (typeof callId !== 'string') return state

      let next = state
      if (state.pendingCalls.length > 0) {
        const pendingCalls = state.pendingCalls.filter(entry => entry.callId !== callId)
        if (pendingCalls.length !== state.pendingCalls.length) {
          next = { ...next, pendingCalls }
        }
      }

      const call = state.pendingCalls.find(entry => entry.callId === callId)
      const markExecutorStep = () => {
        if (lastRoleOf(state) !== 'executor' || next.executorStepHadToolResult) return
        next = { ...next, executorStepHadToolResult: true }
      }

      if (isFailedToolResult(data)) {
        if (
          call?.name === TOOL_HANDOFF
          || call?.name === TOOL_REPLAN
          || isPlannerReadOnlyDenial(data)
        ) {
          // 控制工具被拒（例如角色不符）或 Planner 只读护栏拦截不是执行工具失败。
          markExecutorStep()
          return next
        }
        next = { ...next, consecutiveErrorResults: state.consecutiveErrorResults + 1 }
        markExecutorStep()
        return next
      }

      if (call?.name === TOOL_HANDOFF && call.plan !== undefined) {
        return {
          ...next,
          activePlan: {
            plan: call.plan,
            replanTriggers: call.replanTriggers ?? [],
            skipReview: call.skipReview === true,
            epoch: state.compactionEpoch,
          },
          handoffCount: state.handoffCount + 1,
          executorStepsSinceHandoff: 0,
          consecutiveErrorResults: 0,
          reviewLatch: false,
          frictionLatch: false,
          checkpointLatch: false,
          executorStepHadToolResult: false,
        }
      }

      if (call?.name === TOOL_COMPRESS) {
        // Third-party history compression does not emit DSH
        // compaction/summary or compaction/prune. Treat a successful
        // compress call as a compaction boundary so the next context snapshot
        // restores the full active plan instead of leaving Planner blind.
        next = { ...next, compactionEpoch: state.compactionEpoch + 1 }
      }

      next = { ...next, consecutiveErrorResults: 0 }
      markExecutorStep()
      return next
    }

    case 'user/message': {
      const kind = data?.source?.kind
      if (kind === REVIEW_SOURCE && !state.reviewLatch) {
        return { ...state, reviewLatch: true }
      }
      if (kind === FRICTION_SOURCE && !state.frictionLatch) {
        return { ...state, frictionLatch: true }
      }
      if (kind === CHECKPOINT_SOURCE && !state.checkpointLatch) {
        return { ...state, checkpointLatch: true }
      }
      return state
    }

    // A successful compaction summary or prune may replace the
    // orchestrator_handoff call (the only normal home of the active plan) in
    // model history. Advance the epoch so the next context snapshot restores
    // the full plan and its replan triggers.
    case 'compaction/summary':
    case 'compaction/prune':
      return { ...state, compactionEpoch: state.compactionEpoch + 1 }

    case 'step/start':
      return state.executorStepHadToolResult === true
        ? { ...state, executorStepHadToolResult: false }
        : state

    case 'step/end': {
      let next = state
      if (
        state.enabled
        && !state.halted
        && state.executorStepHadToolResult === true
        && lastRoleOf(state) === 'executor'
      ) {
        next = { ...next, executorStepsSinceHandoff: state.executorStepsSinceHandoff + 1 }
      }
      if (state.executorStepHadToolResult === true) {
        next = { ...next, executorStepHadToolResult: false }
      }
      return next
    }

    case 'turn/start':
      return {
        ...state,
        activePlan: null,
        handoffCount: 0,
        executorStepsSinceHandoff: 0,
        executorStepHadToolResult: false,
        consecutiveErrorResults: 0,
        reviewLatch: false,
        frictionLatch: false,
        checkpointLatch: false,
        pendingCalls: [],
      }

    case 'turn/end': {
      let next = state
      if (state.pendingCalls.length > 0) next = { ...next, pendingCalls: [] }
      if (state.executorStepHadToolResult === true) {
        next = { ...next, executorStepHadToolResult: false }
      }
      const failure = data?.reason?.kind === 'error' ? data.reason.error : null
      if (
        failure?.code === 'MODEL_SWITCH_COMPACTION_FAILED'
        && state.enabled
        && !state.halted
      ) {
        const message = failure.message ?? failure.reason ?? failure.code
        next = { ...next, halted: true, haltedMessage: String(message) }
      }
      return next
    }

    default:
      return state
  }
}

/**
 * Build the raw Client view. `wire.view` runs this through a small string-keyed
 * cache so internal-only state changes (pendingCalls, pendingCommand) return
 * the exact previous object and do not publish.
 */
function buildView(state, config) {
  return {
    enabled: state.enabled,
    halted: state.halted,
    suspended: isOrchestratorSuspended(state),
    planner: state.planner,
    executor: state.executor,
    nextRole: nextRoleOf(state),
    lastRole: lastRoleOf(state),
    planPreview: planPreview(state.activePlan),
    handoffCount: state.handoffCount,
    maxHandoffsPerTurn: config.maxHandoffsPerTurn,
    autoReview: config.autoReview,
    enforcePlannerReadOnly: config.enforcePlannerReadOnly,
    executorStepsSinceHandoff: state.executorStepsSinceHandoff,
    maxExecutorStepsPerHandoff: config.maxExecutorStepsPerHandoff,
    returnToPlannerOnUserMessage: config.returnToPlannerOnUserMessage,
    consecutiveErrorResults: state.consecutiveErrorResults,
    reviewLatch: state.reviewLatch,
    frictionLatch: state.frictionLatch,
    haltedMessage: state.haltedMessage,
  }
}

export function makeOrchestratorProjection(config) {
  const viewCache = new Map()
  return {
    key: PROJECTION_KEY,
    stateSchema,
    stateVersion: STATE_VERSION,
    init() {
      return initialOrchestratorState()
    },
    apply: applyOrchestratorEvent,
    wire: {
      viewSchema,
      view(state) {
        const candidate = buildView(state, config)
        const key = JSON.stringify(candidate)
        const cached = viewCache.get(key)
        if (cached !== undefined) return cached
        if (viewCache.size >= 500) viewCache.clear()
        viewCache.set(key, candidate)
        return candidate
      },
    },
  }
}

export { routeSchema, viewSchema, stateSchema }
