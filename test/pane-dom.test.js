import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { en } from '../src/client/locales.js'

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)))
const requireFromHere = createRequire(import.meta.url)
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const { window } = dom
for (const key of [
  'window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
]) {
  try {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
  } catch {
    // Some Node globals (for example navigator) may be exposed as non-configurable getters.
  }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')

const PLANNER = { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' }
const EXECUTOR = { provider: 'anthropic', model: 'claude-sonnet', reasoningEffort: 'medium' }
const OTHER_PLANNER = { provider: 'google', model: 'gemini-pro', reasoningEffort: 'high' }

const MODELS = {
  'gpt-5': {
    name: 'GPT-5',
    reasoning: {
      efforts: [{ id: 'high', name: 'High' }, { id: 'medium', name: 'Medium' }],
      defaultEffort: 'high',
    },
  },
  'gpt-5-mini': { name: 'GPT-5 mini' },
  'claude-sonnet': {
    name: 'Claude Sonnet',
    reasoning: { efforts: [{ id: 'medium', name: 'Medium' }], defaultEffort: 'medium' },
  },
  'gemini-pro': {
    name: 'Gemini Pro',
    reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
  },
}

const GROUPS = [
  { id: 'openai', name: 'OpenAI', models: [MODELS['gpt-5'], MODELS['gpt-5-mini']].map((model, index) => ({ id: index === 0 ? 'gpt-5' : 'gpt-5-mini', ...model })) },
  { id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-sonnet', ...MODELS['claude-sonnet'] }] },
  { id: 'google', name: 'Google', models: [{ id: 'gemini-pro', ...MODELS['gemini-pro'] }] },
]

const translate = (key, vars = {}) => String(en[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => (
  vars[name] == null ? '' : String(vars[name])
))

function makeView(overrides = {}) {
  return {
    enabled: false,
    halted: false,
    suspended: false,
    planner: null,
    executor: null,
    nextRole: null,
    lastRole: null,
    planPreview: null,
    handoffCount: 0,
    maxHandoffsPerTurn: 6,
    autoReview: true,
    enforcePlannerReadOnly: true,
    executorStepsSinceHandoff: 0,
    maxExecutorStepsPerHandoff: 12,
    returnToPlannerOnUserMessage: true,
    consecutiveErrorResults: 0,
    reviewLatch: false,
    frictionLatch: false,
    haltedMessage: null,
    ...overrides,
  }
}

function makeDirectory(overrides = {}) {
  return {
    current: null,
    routable: null,
    groups: GROUPS,
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

let cachedClient
async function loadClient() {
  if (cachedClient !== undefined) return cachedClient
  const source = await readFile(join(rootDir, 'client.js'), 'utf8')
  let definition
  window.__ModuleLoader__ = { load(value) { definition = value } }
  vm.runInNewContext(source, {
    window,
    document: window.document,
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    navigator: window.navigator,
  }, { filename: 'client.js', timeout: 5000 })
  assert.equal(definition?.id, 'dsh-native-orchestrator')
  cachedClient = definition.factory(requireFromHere)
  return cachedClient
}

let cachedPane
async function loadPane() {
  if (cachedPane !== undefined) return cachedPane
  const client = await loadClient()
  const slots = []
  const scope = {
    slots: {
      inject(_name, callback) { return callback() },
      register(options, Component) { slots.push({ options, Component }); return () => {} },
    },
    modelDirectories: {
      directoryFor() { throw new Error('DOM tests inject their own modelStore') },
    },
    remote: {
      models: { catalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      commands: { execute: async () => ({ ok: true, value: undefined }) },
    },
  }
  client.apply({
    effect(callback) { return callback() },
    locale: { register() { return () => {} } },
    inject(_dependencies, callback) { callback(scope) },
  })
  cachedPane = slots.find(slot => slot.options.name === 'conversation.input.model.pane').Component
  return cachedPane
}

async function createHarness(initial = {}) {
  const Pane = await loadPane()
  const container = window.document.createElement('div')
  window.document.body.appendChild(container)
  const root = createRoot(container)
  let directory = initial.directory ?? makeDirectory()
  const listeners = new Set()
  const store = {
    load: initial.load ?? (async () => directory),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => directory,
  }
  const state = {
    view: initial.view === undefined ? null : initial.view,
    modelSelection: initial.modelSelection === undefined ? null : initial.modelSelection,
    locked: false,
    reportFailure: initial.reportFailure ?? (() => {}),
    refreshCatalog: initial.refreshCatalog ?? (async () => ({
      groups: directory.groups,
      failures: directory.failures,
    })),
    runCommand: initial.runCommand ?? (async () => ({ ok: true, text: '' })),
  }
  const props = () => ({
    sessionId: 'session-1',
    locked: state.locked,
    useSession: selector => selector({ subagent: null }),
    useSessions: selector => selector({ byId: { 'session-1': { origin: 'root' } } }),
    useProjection: key => (key === 'orchestrator' ? state.view : state.modelSelection),
    t: translate,
    reportFailure: state.reportFailure,
    modelStore: store,
    refreshCatalog: state.refreshCatalog,
    runCommand: state.runCommand,
  })
  const render = async () => {
    await act(async () => {
      root.render(React.createElement(Pane, props()))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
  }
  await render()

  return {
    container,
    get view() { return state.view },
    get modelSelection() { return state.modelSelection },
    get directory() { return directory },
    async update(patch) {
      Object.assign(state, patch)
      await render()
    },
    async replaceDirectory(next) {
      await act(async () => {
        directory = next
        for (const listener of [...listeners]) listener()
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    },
    async click(element) {
      await act(async () => {
        element.click()
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    },
    async settle() {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    },
    async dispose() {
      await act(async () => { root.unmount() })
      container.remove()
    },
  }
}

const rowsOf = container => [...container.querySelectorAll('.dsh-orch-route')]
const primaryOf = container => container.querySelector('.dsh-orch-primary')
const optionNames = container => [...container.querySelectorAll('.dsh-orch-optionName')].map(node => node.textContent)

function optionByName(container, name) {
  return [...container.querySelectorAll('.dsh-orch-option')]
    .find(option => option.querySelector('.dsh-orch-optionName')?.textContent === name)
}

test('pane initializes from saved routes, or prefills Planner from the current model', async () => {
  const saved = await createHarness({
    view: makeView({ enabled: true, planner: PLANNER, executor: EXECUTOR, nextRole: 'executor', lastRole: 'executor' }),
  })
  try {
    const rows = rowsOf(saved.container)
    assert.equal(rows.length, 2)
    assert.match(rows[0].textContent, /Planner/)
    assert.match(rows[0].textContent, /GPT-5/)
    assert.match(rows[0].textContent, /High/)
    assert.match(rows[0].textContent, /openai/)
    assert.match(rows[1].textContent, /Claude Sonnet/)
    assert.match(rows[1].textContent, /anthropic/)
    assert.equal(primaryOf(saved.container).textContent.trim(), 'On')
    assert.equal(primaryOf(saved.container).disabled, true)
  } finally {
    await saved.dispose()
  }

  const prefilled = await createHarness({
    view: makeView(),
    modelSelection: { lastUsed: PLANNER, next: null },
  })
  try {
    const rows = rowsOf(prefilled.container)
    assert.match(rows[0].textContent, /GPT-5/)
    assert.match(rows[1].textContent, /Choose model/)
    assert.match(prefilled.container.textContent, /Choose a model for both Planner and Executor/)
    assert.equal(primaryOf(prefilled.container).disabled, true)
  } finally {
    await prefilled.dispose()
  }
})

test('draft follows clean saved routes and preserves dirty local choices across external updates', async () => {
  const clean = await createHarness({
    view: makeView({ enabled: true, planner: PLANNER, executor: EXECUTOR, nextRole: 'planner', lastRole: 'planner' }),
  })
  try {
    assert.match(rowsOf(clean.container)[0].textContent, /GPT-5/)
    await clean.update({
      view: makeView({ enabled: true, planner: OTHER_PLANNER, executor: EXECUTOR, nextRole: 'planner', lastRole: 'planner' }),
    })
    assert.match(rowsOf(clean.container)[0].textContent, /Gemini Pro/)
    assert.match(rowsOf(clean.container)[0].textContent, /google/)
  } finally {
    await clean.dispose()
  }

  const dirty = await createHarness({
    view: makeView({ enabled: true, planner: PLANNER, executor: EXECUTOR, nextRole: 'planner', lastRole: 'planner' }),
  })
  try {
    await dirty.click(rowsOf(dirty.container)[0])
    const mini = optionByName(dirty.container, 'GPT-5 mini')
    assert.ok(mini, 'Planner picker should list GPT-5 mini')
    await dirty.click(mini)
    assert.match(rowsOf(dirty.container)[0].textContent, /GPT-5 mini/)
    assert.equal(primaryOf(dirty.container).textContent.trim(), 'Apply')

    await dirty.update({
      view: makeView({ enabled: true, planner: OTHER_PLANNER, executor: EXECUTOR, nextRole: 'planner', lastRole: 'planner' }),
    })
    assert.match(rowsOf(dirty.container)[0].textContent, /GPT-5 mini/)
    assert.equal(rowsOf(dirty.container)[0].textContent.includes('Gemini Pro'), false)
    assert.equal(primaryOf(dirty.container).textContent.trim(), 'Apply')
  } finally {
    await dirty.dispose()
  }
})

test('submit sends the right command, clears applied drafts on off, and shows the full receipt', async () => {
  const calls = []
  const receipt = 'Orchestrator enabled. Next role: Planner.\nNote: same model\nWarning: smaller window'
  const h = await createHarness({
    view: makeView({ planner: PLANNER, executor: EXECUTOR }),
    runCommand: async (line) => {
      calls.push(line)
      return { ok: true, text: receipt }
    },
  })
  try {
    assert.equal(primaryOf(h.container).textContent.trim(), 'Enable')
    await h.click(primaryOf(h.container))
    assert.deepEqual(calls, ['/orchestrator on'])
    const notice = h.container.querySelector('.dsh-orch-notice')
    assert.ok(notice)
    assert.equal(notice.textContent, receipt)
    assert.match(notice.textContent, /Note: same model/)
    assert.match(notice.textContent, /Warning: smaller window/)

    await h.click(rowsOf(h.container)[0])
    await h.click(optionByName(h.container, 'GPT-5 mini'))
    await h.click(primaryOf(h.container))
    assert.deepEqual(calls, [
      '/orchestrator on',
      '/orchestrator on planner=openai/gpt-5-mini executor=anthropic/claude-sonnet@medium',
    ])
  } finally {
    await h.dispose()
  }
})

test('paused views offer Resume and name the pause reason', async () => {
  const h = await createHarness({
    view: makeView({
      enabled: true,
      halted: true,
      haltedMessage: 'compaction failed',
      planner: PLANNER,
      executor: EXECUTOR,
      nextRole: null,
      lastRole: EXECUTOR,
    }),
  })
  try {
    let primary = primaryOf(h.container)
    assert.equal(primary.textContent.trim(), 'Resume')
    assert.equal(primary.disabled, false)
    assert.equal(h.container.querySelector('.dsh-orch-badge').getAttribute('data-tone'), 'warn')
    assert.match(h.container.querySelector('.dsh-orch-badge').textContent, /Paused · switch failed/)
    assert.match(h.container.textContent, /compaction failed/)

    await h.update({
      view: makeView({
        enabled: true,
        suspended: true,
        planner: PLANNER,
        executor: EXECUTOR,
        nextRole: null,
        lastRole: PLANNER,
      }),
    })
    primary = primaryOf(h.container)
    assert.equal(primary.textContent.trim(), 'Resume')
    assert.equal(primary.disabled, false)
    assert.match(h.container.querySelector('.dsh-orch-badge').textContent, /Paused · manual switch/)
  } finally {
    await h.dispose()
  }
})

test('a stale refresh response is discarded after the host publishes a newer catalog snapshot', async () => {
  let resolveRefresh
  const h = await createHarness({
    view: makeView(),
    modelSelection: { lastUsed: PLANNER, next: null },
    directory: makeDirectory({
      failures: [{ id: 'missing', name: 'Missing', message: 'offline' }],
    }),
    refreshCatalog: () => new Promise((resolve) => { resolveRefresh = resolve }),
  })
  try {
    const retry = h.container.querySelector('.dsh-orch-retry')
    assert.ok(retry)
    await h.click(retry)
    assert.equal(typeof resolveRefresh, 'function')
    assert.match(h.container.textContent, /Refreshing…/)

    const newerGroups = [{ id: 'new', name: 'New Provider', models: [{ id: 'new-model', name: 'New Model' }] }]
    await h.replaceDirectory(makeDirectory({ groups: newerGroups, failures: [] }))
    const staleGroups = [{ id: 'stale', name: 'Stale Provider', models: [{ id: 'stale-model', name: 'Stale Model' }] }]
    await act(async () => {
      resolveRefresh({ groups: staleGroups, failures: [] })
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    await h.click(rowsOf(h.container)[0])
    assert.deepEqual(optionNames(h.container), ['New Model'])
    assert.equal(optionNames(h.container).includes('Stale Model'), false)
  } finally {
    await h.dispose()
  }
})

test('a successful fallback refresh clears the initial catalog load error', async () => {
  const h = await createHarness({
    view: makeView({ planner: PLANNER, executor: EXECUTOR }),
    directory: makeDirectory({ status: 'error', error: 'initial failed', groups: [], failures: [] }),
    load: async () => { throw new Error('initial failed') },
    refreshCatalog: async () => ({ groups: GROUPS, failures: [] }),
  })
  try {
    assert.match(h.container.textContent, /Could not load models: .*initial failed/)
    const retry = h.container.querySelector('.dsh-orch-retry')
    assert.ok(retry)
    await h.click(retry)
    assert.equal(h.container.textContent.includes('Could not load models'), false)
    await h.click(rowsOf(h.container)[0])
    assert.ok(optionNames(h.container).includes('GPT-5'))
  } finally {
    await h.dispose()
  }
})

test('pane traps Tab inside itself, keeps Escape local and restores focus after closing the picker', async () => {
  const h = await createHarness({
    view: makeView({ planner: PLANNER, executor: EXECUTOR }),
  })
  try {
    let rows = rowsOf(h.container)
    assert.equal(document.activeElement, rows[0])
    const primary = primaryOf(h.container)
    const configLink = h.container.querySelector('.dsh-orch-configLink')
    assert.ok(configLink)

    const backwards = new window.KeyboardEvent('keydown', {
      key: 'Tab', shiftKey: true, bubbles: true, cancelable: true,
    })
    await act(async () => { rows[0].dispatchEvent(backwards) })
    assert.equal(backwards.defaultPrevented, true)
    assert.equal(document.activeElement, configLink)

    const forwards = new window.KeyboardEvent('keydown', {
      key: 'Tab', bubbles: true, cancelable: true,
    })
    await act(async () => {
      rows[0].focus()
      rows[0].dispatchEvent(forwards)
    })
    assert.equal(forwards.defaultPrevented, true)
    assert.equal(document.activeElement, rows[1])

    await h.click(rows[0])
    const search = h.container.querySelector('.dsh-orch-search')
    assert.ok(search)
    assert.equal(document.activeElement, search)
    const escape = new window.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    })
    await act(async () => {
      search.dispatchEvent(escape)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(escape.defaultPrevented, true)
    rows = rowsOf(h.container)
    assert.equal(rows.length, 2)
    assert.equal(document.activeElement, rows[0])
  } finally {
    await h.dispose()
  }
})

test('focus returns to the pane when a late view update disables the button after the command RPC', async () => {
  let resolveCommand
  const h = await createHarness({
    view: makeView({ planner: PLANNER, executor: EXECUTOR }),
    runCommand: () => new Promise((resolve) => { resolveCommand = resolve }),
  })
  try {
    const primary = primaryOf(h.container)
    await act(async () => { primary.focus() })
    assert.equal(document.activeElement, primary)
    await h.click(primary)
    assert.equal(typeof resolveCommand, 'function')
    assert.equal(primaryOf(h.container).disabled, true)

    await act(async () => {
      resolveCommand({ ok: true, text: 'enabled' })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(document.activeElement, primaryOf(h.container))

    await act(async () => { primaryOf(h.container).blur() })
    assert.equal(document.activeElement, document.body)
    await h.update({
      view: makeView({
        enabled: true,
        planner: PLANNER,
        executor: EXECUTOR,
        nextRole: 'planner',
        lastRole: 'planner',
      }),
    })
    assert.equal(h.container.contains(document.activeElement), true)
    assert.equal(document.activeElement.classList.contains('dsh-orch-route'), true)
    assert.equal(primaryOf(h.container).disabled, true)
  } finally {
    await h.dispose()
  }
})

test('pane displays guard-on notice by default and prompt-only notice when disabled', async () => {
  const guarded = await createHarness({
    view: makeView({
      enabled: true,
      planner: PLANNER,
      executor: EXECUTOR,
      nextRole: 'planner',
      lastRole: 'planner',
      enforcePlannerReadOnly: true,
    }),
  })
  try {
    assert.match(guarded.container.textContent, /Planner read-only guard is on/)
  } finally {
    await guarded.dispose()
  }

  const soft = await createHarness({
    view: makeView({
      enabled: true,
      planner: PLANNER,
      executor: EXECUTOR,
      nextRole: 'planner',
      lastRole: 'planner',
      enforcePlannerReadOnly: false,
    }),
  })
  try {
    assert.match(soft.container.textContent, /prompt agreement, not a sandbox/)
  } finally {
    await soft.dispose()
  }
})

test('configuration pane loads, validates, saves and resets through the command channel', async () => {
  const baseConfig = {
    autoReview: true,
    maxHandoffsPerTurn: 6,
    frictionThreshold: 2,
    enforcePlannerReadOnly: true,
    maxExecutorStepsPerHandoff: 24,
    returnToPlannerOnUserMessage: true,
    plannerAllowedTools: [],
  }
  const savedConfig = {
    ...baseConfig,
    autoReview: false,
    maxHandoffsPerTurn: 8,
    plannerAllowedTools: ['mnemon_document_search'],
  }
  const calls = []
  const h = await createHarness({
    view: makeView({ enabled: true, planner: PLANNER, executor: EXECUTOR, nextRole: 'planner', lastRole: 'planner' }),
    runCommand: async (line) => {
      calls.push(line)
      if (line === '/orchestrator config') return { ok: true, text: JSON.stringify(baseConfig) }
      if (line === '/orchestrator config set autoReview=false maxHandoffsPerTurn=8 frictionThreshold=2 enforcePlannerReadOnly=true maxExecutorStepsPerHandoff=24 returnToPlannerOnUserMessage=true plannerAllowedTools=mnemon_document_search') {
        return { ok: true, text: JSON.stringify(savedConfig) }
      }
      if (line === '/orchestrator config reset') return { ok: true, text: JSON.stringify(baseConfig) }
      return { ok: true, text: '' }
    },
  })
  const setValue = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  try {
    const configLink = h.container.querySelector('.dsh-orch-configLink')
    assert.ok(configLink)
    await h.click(configLink)
    await h.settle()
    assert.deepEqual(calls, ['/orchestrator config'])
    assert.match(h.container.textContent, /Configuration/)
    const checks = [...h.container.querySelectorAll('.dsh-orch-configCheck input')]
    const numbers = [...h.container.querySelectorAll('input[type=number]')]
    const text = h.container.querySelector('input[type=text]')
    assert.equal(checks.length, 3)
    assert.equal(numbers.length, 3)
    assert.ok(text)
    assert.equal(document.activeElement, checks[0])

    await h.click(checks[0])
    await act(async () => { setValue(numbers[0], '0') })
    assert.match(h.container.textContent, /must be a whole number/)
    assert.equal(h.container.querySelector('.dsh-orch-configForm .dsh-orch-primary').disabled, true)

    await act(async () => { setValue(numbers[0], '8') })
    await act(async () => { setValue(text, 'mnemon_document_search') })
    const save = h.container.querySelector('.dsh-orch-configForm .dsh-orch-primary')
    assert.equal(save.disabled, false)
    await h.click(save)
    assert.deepEqual(calls, [
      '/orchestrator config',
      '/orchestrator config set autoReview=false maxHandoffsPerTurn=8 frictionThreshold=2 enforcePlannerReadOnly=true maxExecutorStepsPerHandoff=24 returnToPlannerOnUserMessage=true plannerAllowedTools=mnemon_document_search',
    ])
    assert.match(h.container.textContent, /Configuration saved/)
    assert.equal(h.container.querySelectorAll('.dsh-orch-configCheck input')[0].checked, false)

    const reset = [...h.container.querySelectorAll('.dsh-orch-secondary')]
      .find(button => button.textContent === 'Restore defaults')
    assert.ok(reset)
    await h.click(reset)
    assert.equal(calls.at(-1), '/orchestrator config reset')
    assert.match(h.container.textContent, /Default configuration restored/)
    assert.equal(h.container.querySelectorAll('.dsh-orch-configCheck input')[0].checked, true)

    await h.click(h.container.querySelector('.dsh-orch-back'))
    assert.equal(rowsOf(h.container).length, 2)
    assert.equal(document.activeElement, h.container.querySelector('.dsh-orch-configLink'))
  } finally {
    await h.dispose()
  }
})
