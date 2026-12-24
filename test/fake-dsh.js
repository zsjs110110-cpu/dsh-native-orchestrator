import { apply as applyOrchestrator } from '../src/plugin.js'
import { normalizeConfig } from '../src/config.js'

const DEFAULT_MODELS = {
  'openai/gpt-5': {
    context: { contextWindow: 200000 },
    reasoning: {
      efforts: [{ id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
      defaultEffort: 'medium',
    },
  },
  'anthropic/claude-sonnet': {
    context: { contextWindow: 200000 },
    reasoning: {
      efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }],
      defaultEffort: 'medium',
    },
  },
  'openai/gpt-5-mini': {
    context: { contextWindow: 100000 },
    reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' },
  },
  'other/model-x': {
    context: { contextWindow: 128000 },
    reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' },
  },
  'nowindow/model': {},
}

function addListener(store, event, listener, options = {}) {
  let listeners = store.get(event)
  if (!listeners) {
    listeners = []
    store.set(event, listeners)
  }
  if (options?.prepend) listeners.unshift(listener)
  else listeners.push(listener)
  let active = true
  return () => {
    if (!active) return
    active = false
    const index = listeners.indexOf(listener)
    if (index >= 0) listeners.splice(index, 1)
  }
}

function emit(store, event, ...args) {
  const listeners = [...(store.get(event) ?? [])]
  for (const listener of listeners) listener(...args)
}

async function runWaterfall(store, event, arg, fallback) {
  const listeners = [...(store.get(event) ?? [])]
  let index = 0
  const next = async () => {
    if (index >= listeners.length) return fallback()
    const listener = listeners[index++]
    return listener(arg, next)
  }
  return next()
}

function makeEffect(effectCleanups) {
  return (callback) => {
    let cleanup
    let disposed = false
    let active = true
    cleanup = callback()
    const dispose = () => {
      if (!active) return
      active = false
      disposed = true
      if (typeof cleanup === 'function') cleanup()
    }
    effectCleanups.push(dispose)
    return dispose
  }
}

function makeAgentContext() {
  const bus = new Map()
  const effectCleanups = []
  const effect = makeEffect(effectCleanups)
  const sections = []
  const contexts = []
  const tools = new Map()
  const guards = []

  const systemPrompt = {
    getSectionOrder(name) {
      return { TEAM_POLICY: 600, PLAN_POLICY: 500 }[name] ?? 0
    },
    getContextOrder(name) {
      return { PLUGIN_CLIS: 220, WORKING_DIRECTORY: 100 }[name] ?? 0
    },
    section(definition) {
      return effect(() => {
        sections.push(definition)
        return () => {
          const index = sections.indexOf(definition)
          if (index >= 0) sections.splice(index, 1)
        }
      })
    },
    context(definition) {
      return effect(() => {
        contexts.push(definition)
        return () => {
          const index = contexts.indexOf(definition)
          if (index >= 0) contexts.splice(index, 1)
        }
      })
    },
  }

  const toolsService = {
    register(definition) {
      return effect(() => {
        if (tools.has(definition.name)) {
          throw new Error(`tool already registered: ${definition.name}`)
        }
        tools.set(definition.name, definition)
        return () => { tools.delete(definition.name) }
      })
    },
    guard(fn) {
      return effect(() => {
        guards.push(fn)
        return () => {
          const index = guards.indexOf(fn)
          if (index >= 0) guards.splice(index, 1)
        }
      })
    },
  }

  function on(event, listener, options) {
    return effect(() => addListener(bus, event, listener, options))
  }

  return {
    bus,
    effect,
    effectCleanups,
    sections,
    contexts,
    tools,
    guards,
    ctx: { on, effect, systemPrompt, tools: toolsService },
    disposeAll() {
      for (const dispose of [...effectCleanups].reverse()) dispose()
      effectCleanups.length = 0
    },
  }
}

export function createHarness(options = {}) {
  const models = new Map(Object.entries(options.models ?? DEFAULT_MODELS))
  const warnings = []
  const agents = []
  const commands = new Map()
  let projection
  let installed = false
  let commandSeq = 0
  let callSeq = 0
  let turnSeq = 0
  let publishingSessionEvent = false
  const rootBus = new Map()
  const rootEffects = []
  const rootEffect = makeEffect(rootEffects)
  const states = new Map()
  const configEditor = {
    entry: {
      options: {
        id: 'orchestrator',
        name: 'dsh-native-orchestrator',
        config: { ...normalizeConfig({}) },
      },
    },
    inherited: { ...normalizeConfig({}) },
    calls: [],
    async edit(targetEntry, change) {
      const current = { ...(targetEntry.options?.config ?? {}) }
      const inherited = { ...configEditor.inherited }
      const next = await change(current, inherited)
      if (next == null || typeof next !== 'object' || Array.isArray(next)) {
        throw new Error('config editor: change() must return a config object')
      }
      configEditor.calls.push({ entry: targetEntry, current, inherited, next: { ...next } })
      configEditor.lastSaved = { ...next }
    },
  }

  function ensureState(session) {
    if (!states.has(session)) {
      if (!projection) throw new Error('projection not registered')
      states.set(session, projection.init(session.header, 0))
    }
    return states.get(session)
  }

  function append(agent, type, data) {
    if (!agent) throw new Error('append requires an agent')
    if (publishingSessionEvent) {
      throw new Error('session append cannot reenter while another append is being published')
    }
    const session = agent.session
    const event = { type, data, seq: session.seq++ }
    states.set(session, projection.apply(ensureState(session), event))
    publishingSessionEvent = true
    try {
      emit(agent._internal.bus, 'session/event', session, event)
    } finally {
      publishingSessionEvent = false
    }
    return event
  }

  function createAgent({ id, origin } = {}) {
    if (!id) {
      id = `session-${agents.length + 1}`
    }
    if (agents.some(agent => agent.id === id)) throw new Error(`duplicate agent id: ${id}`)

    const internal = makeAgentContext()
    const session = {
      id,
      header: { id, ...(origin === undefined ? {} : { origin }) },
      seq: 0,
    }
    const agent = {
      id,
      session,
      ctx: internal.ctx,
      injected: [],
      steered: [],
      selections: [],
      _internal: internal,
      model: {
        select(selection) {
          agent.selections.push(selection)
          append(agent, 'model/selection', selection)
        },
      },
      inject(message) {
        agent.injected.push(message)
      },
      steer(message) {
        agent.steered.push(message)
      },
      followup(message) {
        agent.injected.push(message)
      },
    }
    agents.push(agent)
    if (installed) {
      emit(rootBus, 'agent/created', { agent, source: 'startup' })
    }
    return agent
  }

  function removeAgent(agent) {
    agent._internal.disposeAll()
    emit(rootBus, 'agent/disposed', { agent })
    const index = agents.indexOf(agent)
    if (index >= 0) agents.splice(index, 1)
  }

  const ctx = {
    agents: {
      list: () => [...agents],
      get: id => agents.find(agent => agent.id === id),
    },
    commands: {
      register(definition) {
        if (commands.has(definition.name)) throw new Error(`command already registered: ${definition.name}`)
        commands.set(definition.name, definition)
        return () => { commands.delete(definition.name) }
      },
    },
    llm: {
      async resolveModelInfo(provider, model) {
        const info = models.get(`${provider}/${model}`)
        if (!info) throw new Error(`model not found: ${provider}/${model}`)
        return info
      },
    },
    sessionProjections: {
      async register(definition) {
        if (projection) throw new Error('only one projection is supported by this fake')
        projection = definition
        return {
          stateOf: session => ensureState(session),
        }
      },
    },
    fiber: { entry: configEditor.entry },
    get(name) {
      if (name === 'configEditor') return configEditor
      return ctx[name]
    },
    on: (event, listener) => addListener(rootBus, event, listener),
    effect: rootEffect,
    logger: {
      warn: (...args) => { warnings.push(args.map(arg => String(arg)).join(' ')) },
    },
  }

  async function install(config = {}) {
    const normalized = normalizeConfig(config)
    configEditor.entry.options.config = {
      ...normalized,
      plannerAllowedTools: [...normalized.plannerAllowedTools],
    }
    await applyOrchestrator(ctx, config)
    installed = true
  }

  async function restart(config = {}) {
    for (const agent of [...agents]) agent._internal.disposeAll()
    for (const dispose of [...rootEffects].reverse()) dispose()
    rootEffects.length = 0
    installed = false
    projection = undefined
    await install(config)
  }

  async function sendCommand(agent, line) {
    if (!line.startsWith('/')) throw new Error('command line must begin with /')
    const match = /^\/([^\s]+)(.*)$/s.exec(line)
    if (!match) throw new Error('invalid command line')
    const name = match[1]
    const rawInput = match[2]
    const definition = commands.get(name)
    if (!definition) throw new Error(`unknown command: ${name}`)
    const commandId = `cmd-${++commandSeq}`
    append(agent, 'command/run', {
      commandId,
      name,
      ...(definition.recordInput === false ? {} : { args: rawInput }),
      source: { kind: 'user' },
    })
    const result = await definition.handler({
      commandId,
      agent,
      rawInput,
      attachments: [],
      signal: new AbortController().signal,
    })
    append(agent, 'command/done', {
      commandId,
      kind: result.kind,
      ...(result.text === undefined ? {} : { text: result.text }),
    })
    return { commandId, result }
  }

  async function runTool(agent, name, args = {}, options = {}) {
    const callId = `call-${++callSeq}`
    const argumentsJson = JSON.stringify(args)
    append(agent, 'tool/call', { callId, name, arguments: argumentsJson })
    const exec = {
      agent,
      name,
      callId,
      arguments: args,
      ...(options.parent === undefined ? {} : { parent: options.parent }),
    }
    const definition = agent._internal.tools.get(name)
    let outcome

    const decision = await runWaterfall(
      agent._internal.bus,
      'tools/pre-execute',
      exec,
      async () => ({ kind: 'allow' }),
    )
    if (decision?.kind === 'deny') {
      const info = decision.info
      outcome = {
        isError: true,
        error: {
          code: info?.code ?? 'POLICY_DENIED',
          message: decision.reason,
          ...(info === undefined ? {} : { info }),
        },
      }
    } else {
      let guardDenial
      for (const guard of [...agent._internal.guards]) {
        const denied = guard(exec)
        if (denied !== undefined) {
          guardDenial = typeof denied === 'string' ? { reason: denied } : denied
          break
        }
      }
      if (guardDenial !== undefined) {
        const info = guardDenial.info
        outcome = {
          isError: true,
          error: {
            code: info?.code ?? 'GUARD_DENIED',
            message: guardDenial.reason,
            ...(info === undefined ? {} : { info }),
          },
        }
      } else if (!definition) {
        outcome = { isError: true, error: { code: 'UNKNOWN_TOOL', message: `unknown tool: ${name}` } }
      } else {
        try {
          const value = await definition.execute(args, {
            ...exec,
            signal: new AbortController().signal,
          })
          outcome = { isError: false, value }
        } catch (error) {
          outcome = { isError: true, error: { code: 'TOOL_FAILED', message: error instanceof Error ? error.message : String(error) } }
        }
      }
    }

    const result = {
      isError: outcome.isError === true,
      ...(outcome.isError
        ? { error: outcome.error }
        : { value: outcome.value }),
      content: [],
    }

    // DSH publishes tools/result synchronously before appending the durable
    // tool/result event. Keep that ordering in this fake.
    emit(agent._internal.bus, 'tools/result', exec, result)
    append(agent, 'tool/result', {
      message: { toolCallId: callId, isError: result.isError === true, content: [] },
      ...(result.isError
        ? {
          error: {
            name: outcome.error.info?.name ?? 'ToolError',
            code: outcome.error.info?.code ?? outcome.error.code,
            reason: outcome.error.message,
          },
        }
        : {}),
    })
    return { callId, ok: !outcome.isError, ...outcome }
  }

  function failTool(agent, name = 'read_file') {
    const callId = `call-${++callSeq}`
    const exec = { agent, name, callId, arguments: {} }
    const result = { isError: true, error: { code: 'TOOL_FAILED', message: 'boom' }, content: [] }
    emit(agent._internal.bus, 'tools/result', exec, result)
    append(agent, 'tool/result', {
      message: { toolCallId: callId, isError: true, content: [] },
      error: { name: 'ToolError', code: 'TOOL_FAILED', reason: 'boom' },
    })
  }

  function requestHeader(agent, selectionOverride) {
    const state = ensureState(agent.session)
    const selection = selectionOverride ?? state.pending ?? state.lastUsed
    if (!selection) throw new Error('no model selection is available to request')
    const config = { provider: selection.provider, model: selection.model }
    if (selection.reasoningEffort !== undefined) config.reasoningEffort = selection.reasoningEffort
    append(agent, 'request/header', { header: { config } })
  }

  function startTurn(agent) {
    append(agent, 'turn/start', { turn: ++turnSeq })
  }

  function endStep(agent) {
    append(agent, 'step/end', { turn: turnSeq })
  }

  function claimUserMessage(agent, message = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'stop and adjust' }], source: { kind: 'user' } }) {
    emit(agent._internal.bus, 'agent/inbox/claimed', { agent, message, turn: turnSeq })
  }

  function turnStopping(agent) {
    emit(agent._internal.bus, 'agent/turn-stopping', { agent, turn: turnSeq, signal: new AbortController().signal })
  }

  function state(agent) {
    return ensureState(agent.session)
  }

  function toolNames(agent) {
    return [...agent._internal.tools.keys()]
  }

  function unload() {
    installed = false
    for (const dispose of [...rootEffects].reverse()) dispose()
    rootEffects.length = 0
  }

  return {
    ctx,
    install,
    restart,
    createAgent,
    removeAgent,
    sendCommand,
    runTool,
    failTool,
    requestHeader,
    startTurn,
    endStep,
    claimUserMessage,
    turnStopping,
    append,
    state,
    toolNames,
    unload,
    warnings: () => [...warnings],
    agents: () => [...agents],
    commands,
    configEditor,
    get installed() { return installed },
  }
}
