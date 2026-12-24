import { z } from 'zod'
import {
  CHECKPOINT_SOURCE,
  COMMAND_NAME,
  FRICTION_SOURCE,
  REVIEW_SOURCE,
  TOOL_COMPRESS,
  TOOL_HANDOFF,
  TOOL_REPLAN,
  normalizeSelection,
  parseOrchestratorCommand,
  selectionEquals,
} from './routes.js'
import { normalizeHandoffArgs, normalizeReplanArgs } from './tool-args.js'
import { classifyToolResult } from './tool-result.js'
import { DEFAULT_CONFIG } from './config.js'

export const PROJECTION_KEY = 'orchestrator'
export const STATE_VERSION = 8
const MAX_SEEN_FAILED_JOB_IDS = 64
const MAX_TRACKED_JOB_RUNS = 64

const routeSchema = z.union([
  z.null(),
  z.object({
    provider: z.string().min(1),
    model: z.string().min(1),
    reasoningEffort: z.string().min(1).optional(),
  }),
])

const waiverSchema = z.object({
  criterion: z.string().min(1),
  baseline: z.string().min(1),
  observed: z.string().min(1),
  reason: z.string().min(1),
  evidence: z.string().min(1).optional(),
})

const activePlanSchema = z.union([
  z.null(),
  z.object({
    plan: z.string().min(1),
    replanTriggers: z.array(z.string()),
    skipReview: z.boolean(),
    stageGate: z.string().nullable(),
    allowedExitCodes: z.array(z.number().int()),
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
  acceptanceCriteria: z.array(z.string()).optional(),
  acceptanceCriteriaProvided: z.boolean().optional(),
  maxCandidates: z.number().int().positive().nullable().optional(),
  waivers: z.array(waiverSchema).optional(),
  stageGate: z.string().nullable().optional(),
  allowedExitCodes: z.array(z.number().int()).optional(),
  allowedExitCodesProvided: z.boolean().optional(),
  clearOpenItems: z.boolean().optional(),
  replanKind: z.enum(['replan', 'stage_complete']).optional(),
  evidence: z.array(z.string()).optional(),
  openItems: z.array(z.string()).optional(),
})

const jobRunSchema = z.object({
  jobId: z.string().min(1),
  callId: z.string().nullable(),
  rootCallId: z.string().nullable(),
  status: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  settled: z.boolean(),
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
  lockedCriteria: z.array(z.string()),
  maxCandidates: z.number().int().positive().nullable(),
  waivers: z.array(waiverSchema),
  openItems: z.array(z.string()),
  lastEvidence: z.array(z.string()),
  seenFailedJobIds: z.array(z.string()),
  // Durable job lifecycle events are the only replayable place that carries a
  // shell command's real process result. Keep just enough linkage to attach
  // its settled exit code to the matching tool/result.
  jobRuns: z.array(jobRunSchema),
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
    lockedCriteria: [],
    maxCandidates: null,
    waivers: [],
    openItems: [],
    lastEvidence: [],
    seenFailedJobIds: [],
    jobRuns: [],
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

function appendUniqueStrings(existing, incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) return existing
  const out = [...existing]
  for (const item of incoming) {
    if (!out.includes(item)) out.push(item)
  }
  return out
}

function waiverKey(w) {
  return [w.criterion, w.baseline, w.observed, w.reason, w.evidence ?? ''].join('\u0000')
}

function appendUniqueWaivers(existing, incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) return existing
  const seen = new Set(existing.map(waiverKey))
  const out = [...existing]
  for (const waiver of incoming) {
    const key = waiverKey(waiver)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(waiver)
  }
  return out
}

function appendSeenJobId(existing, jobId) {
  if (jobId == null || existing.includes(jobId)) return existing
  const next = [...existing, jobId]
  return next.length > MAX_SEEN_FAILED_JOB_IDS
    ? next.slice(next.length - MAX_SEEN_FAILED_JOB_IDS)
    : next
}

function jobExitCode(data) {
  if (Number.isSafeInteger(data?.exitCode)) return data.exitCode
  if (data?.status !== undefined && data?.status !== 'completed') return null
  // DSH 0.3.0-rc.4 persists the producer's terminal detail but strips its
  // structured JobOutcome.exitCode. The local job producers document this
  // canonical detail for completed processes ("exit code: N"), so accept only
  // that whole-string form. Never scan stdout/stderr.
  const match = /^\s*exit code:\s*(-?\d+)\s*$/i.exec(String(data?.detail ?? ''))
  if (match == null) return null
  const code = Number(match[1])
  return Number.isSafeInteger(code) ? code : null
}

function recordJobRun(state, eventType, data) {
  const jobId = data?.jobId
  if (typeof jobId !== 'string' || jobId.length === 0) return state
  const callId = typeof data?.toolCall?.callId === 'string' ? data.toolCall.callId : null
  const rootCallId = typeof data?.toolCall?.rootCallId === 'string' ? data.toolCall.rootCallId : null
  const previous = (state.jobRuns ?? []).find(run => run.jobId === jobId)
  if (callId == null && rootCallId == null && previous === undefined) return state

  let run = previous ?? {
    jobId,
    callId,
    rootCallId,
    status: null,
    exitCode: null,
    settled: false,
  }
  if (callId != null && run.callId !== callId) run = { ...run, callId }
  if (rootCallId != null && run.rootCallId !== rootCallId) run = { ...run, rootCallId }

  if (eventType === 'job/settled') {
    const exitCode = jobExitCode(data)
    run = {
      ...run,
      status: typeof data.status === 'string' ? data.status : run.status,
      exitCode: exitCode == null ? run.exitCode : exitCode,
      settled: true,
    }
  }
  if (previous !== undefined && previous === run) return state

  const rest = (state.jobRuns ?? []).filter(item => item.jobId !== jobId)
  const jobRuns = [...rest, run]
  return {
    ...state,
    jobRuns: jobRuns.length > MAX_TRACKED_JOB_RUNS
      ? jobRuns.slice(jobRuns.length - MAX_TRACKED_JOB_RUNS)
      : jobRuns,
  }
}

export function findJobRunForCall(state, callId, rootCallId = null) {
  let byRoot = null
  for (let index = (state.jobRuns?.length ?? 0) - 1; index >= 0; index -= 1) {
    const run = state.jobRuns[index]
    if (callId != null && run.callId === callId) return run
    if (rootCallId != null && byRoot === null && run.rootCallId === rootCallId) byRoot = run
  }
  return byRoot
}

/**
 * Pure fold over committed session events. It never reads outside state and
 * never performs a model switch or an injection.
 */
export function applyOrchestratorEvent(state, event, config = DEFAULT_CONFIG) {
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
          lockedCriteria: [],
          maxCandidates: null,
          waivers: [],
          openItems: [],
          lastEvidence: [],
          seenFailedJobIds: [],
          jobRuns: [],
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
          lockedCriteria: [],
          maxCandidates: null,
          waivers: [],
          openItems: [],
          lastEvidence: [],
          seenFailedJobIds: [],
          jobRuns: [],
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
            acceptanceCriteria: args.acceptanceCriteria,
            acceptanceCriteriaProvided: args.acceptanceCriteriaProvided,
            maxCandidates: args.maxCandidates,
            waivers: args.waivers,
            stageGate: args.stageGate,
            allowedExitCodes: args.allowedExitCodes,
            allowedExitCodesProvided: args.allowedExitCodesProvided,
            clearOpenItems: args.clearOpenItems,
          }
        } catch {
          // 参数不合法的 handoff 仍可能产生 tool/result；保留 name，
          // 以便失败结果被排除出执行失败 streak，而不是被当成普通工具错误。
          call = { callId: data.callId, name: TOOL_HANDOFF }
        }
      } else if (data.name === TOOL_REPLAN) {
        try {
          const args = normalizeReplanArgs(parseJson(data.arguments))
          call = {
            callId: data.callId,
            name: TOOL_REPLAN,
            replanKind: args.kind,
            evidence: args.evidence,
            openItems: args.openItems,
          }
        } catch {
          call = { callId: data.callId, name: TOOL_REPLAN }
        }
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

    case 'job/registered':
    case 'job/settled':
      return recordJobRun(state, event.type, data)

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
      const isControlTool = call?.name === TOOL_HANDOFF || call?.name === TOOL_REPLAN
      const markExecutorStep = () => {
        if (lastRoleOf(state) !== 'executor' || next.executorStepHadToolResult) return
        next = { ...next, executorStepHadToolResult: true }
      }

      const jobRun = findJobRunForCall(state, callId)
      const classification = classifyToolResult(data, {
        isControlTool: false,
        allowedExitCodes: state.activePlan?.allowedExitCodes ?? [],
        seenFailedJobIds: state.seenFailedJobIds ?? [],
        jobId: jobRun?.jobId ?? null,
        exitCode: jobRun?.exitCode ?? null,
      })

      const isExplicitFailure = data?.message?.isError === true || data?.error != null
      if (isExplicitFailure && isControlTool) {
        markExecutorStep()
        return next
      }

      if (classification.outcome === 'ignored') {
        markExecutorStep()
        return next
      }

      if (classification.outcome === 'failure') {
        next = {
          ...next,
          consecutiveErrorResults: state.consecutiveErrorResults + 1,
          seenFailedJobIds: appendSeenJobId(state.seenFailedJobIds ?? [], classification.jobId),
        }
        markExecutorStep()
        return next
      }

      if (classification.outcome === 'duplicate_failure') {
        // Duplicate notification for the same failed job: neither increment
        // nor reset the streak.
        markExecutorStep()
        return next
      }

      if (call?.name === TOOL_HANDOFF && call.plan !== undefined) {
        const lockedCriteria = appendUniqueStrings(state.lockedCriteria ?? [], call.acceptanceCriteria ?? [])
        const waivers = appendUniqueWaivers(state.waivers ?? [], call.waivers ?? [])
        const maxCandidates = call.maxCandidates != null ? call.maxCandidates : (state.maxCandidates ?? null)
        const openItems = call.clearOpenItems === true ? [] : (state.openItems ?? [])
        const allowedExitCodes = call.allowedExitCodesProvided
          ? (call.allowedExitCodes ?? [])
          : (state.activePlan?.allowedExitCodes ?? [])
        return {
          ...next,
          activePlan: {
            plan: call.plan,
            replanTriggers: call.replanTriggers ?? [],
            skipReview: call.skipReview === true,
            stageGate: call.stageGate ?? null,
            allowedExitCodes,
            epoch: state.compactionEpoch,
          },
          lockedCriteria,
          maxCandidates,
          waivers,
          openItems,
          handoffCount: state.handoffCount + 1,
          executorStepsSinceHandoff: 0,
          consecutiveErrorResults: 0,
          seenFailedJobIds: [],
          reviewLatch: false,
          frictionLatch: false,
          checkpointLatch: false,
          executorStepHadToolResult: false,
        }
      }

      if (call?.name === TOOL_REPLAN) {
        const openItems = appendUniqueStrings(state.openItems ?? [], call.openItems ?? [])
        const lastEvidence = (call.evidence?.length ?? 0) > 0
          ? call.evidence
          : (state.lastEvidence ?? [])
        return {
          ...next,
          openItems,
          lastEvidence,
          consecutiveErrorResults: 0,
          seenFailedJobIds: [],
          executorStepsSinceHandoff: 0,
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

    case 'turn/start': {
      const hasOpenItems = (state.openItems?.length ?? 0) > 0
      // A turn that exhausted its handoff budget is usually unfinished. Keep
      // the locked acceptance constraints for the next turn unless a review
      // already confirmed the result. Without this, Turn 2 could silently
      // drop the Turn 1 acceptance criteria when openItems happened to be empty.
      const budgetExhaustedWithoutReview = state.activePlan != null
        && state.handoffCount >= config.maxHandoffsPerTurn
        && state.reviewLatch !== true
      const keepUnresolved = hasOpenItems || budgetExhaustedWithoutReview
      return {
        ...state,
        activePlan: null,
        handoffCount: 0,
        executorStepsSinceHandoff: 0,
        executorStepHadToolResult: false,
        consecutiveErrorResults: 0,
        seenFailedJobIds: [],
        reviewLatch: false,
        frictionLatch: false,
        checkpointLatch: false,
        pendingCalls: [],
        jobRuns: [],
        openItems: hasOpenItems ? state.openItems : [],
        lockedCriteria: keepUnresolved ? state.lockedCriteria : [],
        maxCandidates: keepUnresolved ? state.maxCandidates : null,
        waivers: keepUnresolved ? state.waivers : [],
        lastEvidence: keepUnresolved ? state.lastEvidence : [],
      }
    }

    case 'turn/end': {
      let next = state
      if (state.pendingCalls.length > 0) next = { ...next, pendingCalls: [] }
      if (state.executorStepHadToolResult === true) {
        next = { ...next, executorStepHadToolResult: false }
      }
      if (
        data?.reason?.kind !== 'error'
        && lastRoleOf(state) === 'planner'
        && state.reviewLatch === true
        && (state.openItems?.length ?? 0) === 0
        && (state.lastEvidence?.length ?? 0) > 0
      ) {
        next = { ...next, lastEvidence: [] }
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
    apply(state, event) {
      return applyOrchestratorEvent(state, event, config)
    },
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

export { routeSchema, viewSchema, stateSchema, waiverSchema }
