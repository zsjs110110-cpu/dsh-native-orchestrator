import { randomUUID } from 'node:crypto'
import { normalizeConfig } from './config.js'
import {
  COMMAND_NAME,
  FRICTION_SOURCE,
  REVIEW_SOURCE,
  TOOL_HANDOFF,
  TOOL_REPLAN,
  USAGE,
  formatRoute,
  normalizeSelection,
  parseOrchestratorCommand,
  sameModelDifferentEffort,
  selectionEquals,
} from './routes.js'
import {
  isOrchestratorActive,
  lastRoleOf,
  makeOrchestratorProjection,
  nextRoleOf,
} from './projection.js'
import {
  PROTOCOL_TEXT,
  buildFrictionMessage,
  buildOrchestratorContext,
  buildReviewMessage,
  describeOrchestratorStatus,
  protocolRetirementText,
} from './protocol.js'
import { normalizeHandoffArgs, normalizeReplanArgs } from './tool-args.js'

export const inject = ['agents', 'commands', 'llm', 'sessionProjections']

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

export async function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const projection = await ctx.sessionProjections.register(makeOrchestratorProjection(config))
  const records = new Map()

  function warn(message, error) {
    const logger = ctx.logger
    if (!logger || typeof logger.warn !== 'function') return
    try {
      logger.warn(
        `[dsh-native-orchestrator] ${message}${error === undefined ? '' : `: ${errorMessage(error)}`}`,
      )
    } catch {
      // Logging must never break an agent turn or a plugin cleanup.
    }
  }

  function isSubagent(agent) {
    return agent?.session?.header?.origin === 'subagent'
  }

  function stateOf(agent) {
    return projection.stateOf(agent.session)
  }

  function selectModel(agent, route) {
    const selection = normalizeSelection(route)
    if (selection == null) throw new Error('orchestrator route is not a valid model selection')
    agent.model.select(selection)
  }

  function trySelect(agent, route, why) {
    try {
      selectModel(agent, route)
      return true
    } catch (error) {
      warn(`${why}: could not select model`, error)
      return false
    }
  }

  function makeUserMessage(text, kind) {
    return {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind },
    }
  }

  function validateRoute(route, role, signal) {
    return ctx.llm.resolveModelInfo(route.provider, route.model, signal).then((info) => {
      const contextWindow = info?.context?.contextWindow
      if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) {
        throw new Error(
          `${role} route ${formatRoute(route)} does not declare contextWindow. `
            + 'DSH needs a target context window before it can switch models safely; choose a route that declares one.',
        )
      }
      if (route.reasoningEffort !== undefined) {
        const efforts = info?.reasoning?.efforts
        if (!Array.isArray(efforts) || efforts.length === 0) {
          throw new Error(
            `${role} route ${formatRoute(route)} requests reasoning effort "${route.reasoningEffort}", `
              + 'but this model does not declare reasoning efforts.',
          )
        }
        if (!efforts.some(effort => effort.id === route.reasoningEffort)) {
          const available = efforts.map(effort => effort.id).join(', ')
          throw new Error(
            `${role} route ${formatRoute(route)} requests unknown reasoning effort `
              + `"${route.reasoningEffort}". Available: ${available || '(none)'}.`,
          )
        }
      }
      return contextWindow
    })
  }

  function makeControlTools(agent, record) {
    const toolOutput = {
      schema: { type: 'string' },
      render(_args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
      },
    }

    const handoff = {
      name: TOOL_HANDOFF,
      description: [
        'Planner only. Record the active plan and hand the next model step to Executor.',
        'Use this only when the user request needs work carried out; for a question or a final review answer, answer directly.',
        'The plan should state the goal, constraints, concrete steps and verification. Keep it short and executable.',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          plan: {
            type: 'string',
            description: 'Executable plan for Executor: goal, constraints, steps and verification. Be concise.',
          },
          replan_triggers: {
            type: 'array',
            items: { type: 'string' },
            description: 'Concrete conditions that should stop Executor and return control to Planner.',
          },
          skip_review: {
            type: 'boolean',
            description: 'Skip automatic Planner review after Executor finishes. Use only for low-risk mechanical edits.',
          },
        },
        required: ['plan'],
        additionalProperties: false,
      },
      output: toolOutput,
      host: 'independent',
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const args = normalizeHandoffArgs(rawArgs)
        if (exec?.agent != null && exec.agent !== agent) {
          throw new Error('orchestrator_handoff cannot change another session')
        }
        const state = stateOf(agent)
        if (!isOrchestratorActive(state)) {
          throw new Error('Orchestrator is not active in this session.')
        }
        const role = nextRoleOf(state)
        if (role !== 'planner') {
          throw new Error(
            `orchestrator_handoff can only be called by Planner; the current role is ${role ?? 'none'}.`,
          )
        }
        if (state.handoffCount >= config.maxHandoffsPerTurn) {
          throw new Error(
            `Handoff budget exhausted (${state.handoffCount}/${config.maxHandoffsPerTurn} this turn). `
              + 'Explain the blocker or the remaining work to the user instead of handing off again.',
          )
        }
        try {
          selectModel(agent, state.executor)
        } catch (error) {
          throw new Error(`could not select Executor: ${errorMessage(error)}`)
        }
        return (
          `Plan recorded. Executor will take the next step. `
            + `Handoffs this turn: ${state.handoffCount + 1}/${config.maxHandoffsPerTurn}.`
        )
      },
    }

    const replan = {
      name: TOOL_REPLAN,
      description: [
        'Executor only. Stop the current execution and return control to Planner for replanning.',
        'Call this when a replan trigger occurs, an assumption breaks, or the planned steps are not viable.',
        'Explain the reason and summarize what was done, what failed, the evidence, and the current workspace state.',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            description: 'Short explanation of why planning must be redone.',
          },
          summary: {
            type: 'string',
            description: 'What was done, what failed, evidence, and current files/commands state.',
          },
        },
        required: ['reason', 'summary'],
        additionalProperties: false,
      },
      output: toolOutput,
      host: 'independent',
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const args = normalizeReplanArgs(rawArgs)
        if (exec?.agent != null && exec.agent !== agent) {
          throw new Error('orchestrator_replan cannot change another session')
        }
        const state = stateOf(agent)
        if (!isOrchestratorActive(state)) {
          throw new Error('Orchestrator is not active in this session.')
        }
        const role = nextRoleOf(state)
        if (role !== 'executor') {
          throw new Error(
            `orchestrator_replan can only be called by Executor; the current role is ${role ?? 'none'}.`,
          )
        }
        try {
          selectModel(agent, state.planner)
        } catch (error) {
          throw new Error(`could not select Planner: ${errorMessage(error)}`)
        }
        return [
          'Control returned to Planner for replanning. The previous plan is preserved for revision.',
          `Reason: ${args.reason}`,
          `Summary: ${args.summary}`,
        ].join('\n')
      },
    }

    return [handoff, replan]
  }

  function disposeRecord(record) {
    if (record.disposed) return
    record.disposed = true
    if (records.get(record.agent.id) === record) records.delete(record.agent.id)

    const disposers = record.toolDisposers.splice(0)
    for (const dispose of disposers) {
      try {
        dispose()
      } catch (error) {
        warn('failed to dispose a control tool', error)
      }
    }

    if (typeof record.effectDispose === 'function') {
      try {
        record.effectDispose()
      } catch (error) {
        warn('failed to dispose agent contributions', error)
      }
    } else {
      const contributions = record.disposers
      while (contributions.length > 0) {
        const dispose = contributions.pop()
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // A partially built agent effect must not break agent creation cleanup.
        }
      }
    }
  }

  function uninstallAgent(agent) {
    const record = records.get(agent.id)
    if (record) disposeRecord(record)
  }

  function syncTools(agent, record) {
    if (record.disposed) return
    let state
    try {
      state = stateOf(agent)
    } catch (error) {
      warn('could not read orchestrator state while syncing tools', error)
      return
    }
    const shouldShow = isOrchestratorActive(state)

    if (shouldShow && record.toolDisposers.length === 0) {
      const disposers = []
      try {
        for (const definition of makeControlTools(agent, record)) {
          const dispose = agent.ctx.tools.register(definition)
          if (typeof dispose === 'function') disposers.push(dispose)
        }
        record.toolDisposers = disposers
      } catch (error) {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            // Best-effort rollback of a partially registered pair.
          }
        }
        warn('could not register orchestrator control tools', error)
      }
    } else if (!shouldShow && record.toolDisposers.length > 0) {
      const disposers = record.toolDisposers.splice(0)
      for (const dispose of disposers) {
        try {
          dispose()
        } catch (error) {
          warn('could not dispose an orchestrator control tool', error)
        }
      }
    }
  }

  function handleSessionEvent(agent, record, session, event) {
    if (record.disposed) return
    if (session?.id !== agent.session.id) return
    try {
      let state = stateOf(agent)

      if (event?.type === 'turn/start') {
        record.frictionLatched = false
        record.reviewPending = false
        record.resetCommandId = null
        if (state.enabled && !state.halted && nextRoleOf(state) === 'executor') {
          trySelect(agent, state.planner, 'turn/start reset to Planner')
        }
      } else if (event?.type === 'turn/end') {
        record.frictionLatched = false
        record.reviewPending = false
        const failure = event.data?.reason?.kind === 'error' ? event.data.reason.error : null
        if (
          state.halted
          && failure?.code === 'MODEL_SWITCH_COMPACTION_FAILED'
          && state.lastUsed != null
        ) {
          trySelect(agent, state.lastUsed, 'turn/end rollback after a failed model switch')
        }
      } else if (event?.type === 'user/message') {
        const kind = event.data?.source?.kind
        if (kind === REVIEW_SOURCE) record.reviewPending = false
        if (kind === FRICTION_SOURCE) record.frictionLatched = true
      } else if (event?.type === 'command/run') {
        if (event.data?.name === COMMAND_NAME && typeof event.data.commandId === 'string') {
          let action = null
          try {
            action = parseOrchestratorCommand(event.data.args ?? '').action
          } catch {
            action = null
          }
          record.resetCommandId = action === 'on' || action === 'off' ? event.data.commandId : null
        }
      } else if (event?.type === 'command/done') {
        if (
          record.resetCommandId != null
          && event.data?.commandId === record.resetCommandId
        ) {
          if (event.data.kind === 'success') {
            record.frictionLatched = false
            record.reviewPending = false
          }
          record.resetCommandId = null
        }
      }

      state = stateOf(agent)
      if (!isOrchestratorActive(state)) {
        record.frictionLatched = false
        record.reviewPending = false
      }
      syncTools(agent, record)
    } catch (error) {
      warn('session event handling failed', error)
    }
  }

  function handleToolResult(agent, record, exec, result) {
    if (record.disposed) return
    if (exec?.agent != null && exec.agent !== agent) return
    try {
      const state = stateOf(agent)
      if (!isOrchestratorActive(state)) {
        record.frictionLatched = false
        return
      }

      const failed = result?.isError === true
      if (!failed) {
        if (exec?.name === TOOL_HANDOFF) record.frictionLatched = false
        return
      }
      if (exec?.name === TOOL_HANDOFF || exec?.name === TOOL_REPLAN) return

      if (record.frictionLatched) return
      if (state.frictionLatch) {
        record.frictionLatched = true
        return
      }
      if (nextRoleOf(state) !== 'executor' || lastRoleOf(state) !== 'executor') return
      // tools/result 在 durable 追加之前触发，因此 projection 里的计数还不含本次失败。
      const streak = state.consecutiveErrorResults + 1
      if (streak < config.frictionThreshold) return

      record.frictionLatched = true
      if (!trySelect(agent, state.planner, 'repeated tool errors returned to Planner')) {
        record.frictionLatched = false
        return
      }
      try {
        agent.inject(
          makeUserMessage(
            buildFrictionMessage(streak, config.frictionThreshold),
            FRICTION_SOURCE,
          ),
        )
      } catch (error) {
        warn('could not inject the repeated-error notice', error)
      }
    } catch (error) {
      warn('tool result handling failed', error)
    }
  }

  function handleTurnStopping(agent, record, payload) {
    if (record.disposed) return
    if (payload?.agent != null && payload.agent !== agent) return
    try {
      const state = stateOf(agent)
      if (!state.enabled || state.halted) return
      if (lastRoleOf(state) !== 'executor' || nextRoleOf(state) !== 'executor') return

      const plan = state.activePlan
      const shouldReview = config.autoReview
        && plan != null
        && !plan.skipReview
        && !state.reviewLatch
        && !record.reviewPending

      if (shouldReview) {
        record.reviewPending = true
        if (!trySelect(agent, state.planner, 'automatic review switched to Planner')) {
          record.reviewPending = false
          return
        }
        try {
          agent.steer(makeUserMessage(buildReviewMessage(), REVIEW_SOURCE))
        } catch (error) {
          record.reviewPending = false
          warn('could not steer Planner for automatic review', error)
        }
        return
      }

      // No review will run. Park the next step on Planner so the next user
      // message starts with planning rather than another executor pass.
      trySelect(agent, state.planner, 'prepared Planner for the next user message')
    } catch (error) {
      warn('turn-stopping handling failed', error)
    }
  }

  function installAgent(agent) {
    if (agent == null || isSubagent(agent) || records.has(agent.id)) return
    const record = {
      agent,
      disposed: false,
      effectDispose: null,
      disposers: [],
      toolDisposers: [],
      frictionLatched: false,
      reviewPending: false,
      resetCommandId: null,
    }
    records.set(agent.id, record)

    try {
      record.effectDispose = agent.ctx.effect(() => {
        const disposers = record.disposers
        const own = (dispose) => {
          disposers.push(dispose)
          return dispose
        }

        const sectionOrder = (() => {
          try {
            return agent.ctx.systemPrompt.getSectionOrder('TEAM_POLICY') + 10
          } catch {
            return 610
          }
        })()
        const contextOrder = (() => {
          try {
            return agent.ctx.systemPrompt.getContextOrder('PLUGIN_CLIS') + 1
          } catch {
            return 221
          }
        })()

        own(agent.ctx.systemPrompt.section({
          name: 'orchestrator:protocol',
          order: sectionOrder,
          interpolate: false,
          retirement: protocolRetirementText(),
          text: () => {
            try {
              return isOrchestratorActive(stateOf(agent)) ? PROTOCOL_TEXT : ''
            } catch {
              return ''
            }
          },
        }))
        own(agent.ctx.systemPrompt.context({
          name: 'orchestrator:state',
          order: contextOrder,
          interpolate: false,
          required: true,
          text: () => {
            try {
              return buildOrchestratorContext(stateOf(agent), config, {
                reviewPending: record.reviewPending,
              })
            } catch {
              return ''
            }
          },
        }))
        own(agent.ctx.on('session/event', (session, event) => {
          handleSessionEvent(agent, record, session, event)
        }))
        own(agent.ctx.on('tools/result', (exec, result) => {
          handleToolResult(agent, record, exec, result)
        }))
        own(agent.ctx.on('agent/turn-stopping', (payload) => {
          handleTurnStopping(agent, record, payload)
        }))

        return () => {
          while (disposers.length > 0) {
            const dispose = disposers.pop()
            try {
              if (typeof dispose === 'function') dispose()
            } catch {
              // Agent disposal may already have unwound some contributions.
            }
          }
        }
      }, 'dsh-native-orchestrator: agent contributions')

      syncTools(agent, record)
    } catch (error) {
      warn('could not install orchestrator contributions for an agent', error)
      disposeRecord(record)
    }
  }

  const commandDefinition = {
    name: COMMAND_NAME,
    description: 'Two-model Planner/Executor orchestration: on [planner=… executor=…] | off | status.',
    async handler(invocation) {
      try {
        const agent = invocation.agent
        if (isSubagent(agent)) {
          return { kind: 'error', text: 'Orchestrator is only available in a top-level session.' }
        }
        const command = parseOrchestratorCommand(invocation.rawInput)
        const state = stateOf(agent)

        if (command.action === 'status') {
          return { kind: 'success', text: describeOrchestratorStatus(state, config) }
        }

        if (command.action === 'off') {
          return {
            kind: 'success',
            text: state.enabled
              ? 'Orchestrator disabled. The current model was left unchanged.'
              : 'Orchestrator is already off. The current model was left unchanged.',
          }
        }

        const planner = command.planner ?? state.planner
        const executor = command.executor ?? state.executor
        if (planner == null || executor == null) {
          return {
            kind: 'error',
            text: `No routes have been saved in this session yet. Use:\n${USAGE}`,
          }
        }
        if (selectionEquals(planner, executor)) {
          return {
            kind: 'error',
            text: 'Planner and Executor must differ in provider, model, or reasoning effort; identical selections are just one model.',
          }
        }

        let plannerWindow
        let executorWindow
        try {
          plannerWindow = await validateRoute(planner, 'Planner', invocation.signal)
        } catch (error) {
          return { kind: 'error', text: errorMessage(error) }
        }
        try {
          executorWindow = await validateRoute(executor, 'Executor', invocation.signal)
        } catch (error) {
          return { kind: 'error', text: errorMessage(error) }
        }

        try {
          selectModel(agent, planner)
        } catch (error) {
          return { kind: 'error', text: `Could not select the Planner model: ${errorMessage(error)}` }
        }

        const lines = [
          'Orchestrator enabled. Next role: Planner.',
          `Planner: ${formatRoute(planner)}`,
          `Executor: ${formatRoute(executor)}`,
        ]
        if (sameModelDifferentEffort(planner, executor)) {
          lines.push(
            'Note: same provider/model with two effort settings. DSH treats this as one model; no cross-model switch or compaction gate is triggered.',
          )
        } else if (executorWindow < plannerWindow) {
          lines.push(
            `Warning: Executor contextWindow (${executorWindow}) is smaller than Planner's (${plannerWindow}). `
              + 'Switching may trigger DSH summarization (extra model calls billed to the previous model) or fail on long conversations.',
          )
        }
        return { kind: 'success', text: lines.join('\n') }
      } catch (error) {
        return { kind: 'error', text: errorMessage(error) }
      }
    },
  }

  ctx.effect(() => {
    const offCreated = ctx.on('agent/created', ({ agent }) => {
      try {
        installAgent(agent)
      } catch (error) {
        warn('agent/created handling failed', error)
      }
    })
    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      try {
        uninstallAgent(agent)
      } catch (error) {
        warn('agent/disposed handling failed', error)
      }
    })

    for (const agent of ctx.agents.list()) installAgent(agent)

    return () => {
      try {
        if (typeof offCreated === 'function') offCreated()
      } catch {
        // The root listener may already be unwinding with the plugin fiber.
      }
      try {
        if (typeof offDisposed === 'function') offDisposed()
      } catch {
        // The root listener may already be unwinding with the plugin fiber.
      }
      for (const record of [...records.values()]) disposeRecord(record)
      records.clear()
    }
  }, 'dsh-native-orchestrator: lifecycle')

  ctx.effect(() => ctx.commands.register(commandDefinition), 'dsh-native-orchestrator: command')
}
