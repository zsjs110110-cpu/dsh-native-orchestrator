import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const requireFromHere = createRequire(import.meta.url)

async function loadClient() {
  const source = await readFile(join(root, 'client.js'), 'utf8')
  let definition
  const window = {
    __ModuleLoader__: {
      load(value) { definition = value },
    },
  }
  vm.runInNewContext(source, { window, console, setTimeout, clearTimeout, queueMicrotask }, {
    filename: 'client.js',
    timeout: 5000,
  })
  assert.equal(definition?.id, 'dsh-native-orchestrator')
  assert.equal(typeof definition.factory, 'function')
  return definition.factory(requireFromHere)
}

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
    consecutiveErrorResults: 0,
    reviewLatch: false,
    frictionLatch: false,
    haltedMessage: null,
    ...overrides,
  }
}

function renderSummary(Component, view, options = {}) {
  const user = options.user ?? 'root'
  return renderToStaticMarkup(React.createElement(Component, {
    sessionId: 'session-1',
    useSession: selector => selector({ subagent: options.subagent ?? null }),
    useSessions: selector => selector({ byId: { 'session-1': { origin: user } } }),
    useProjection: key => key === 'orchestrator' ? view : null,
    locked: false,
    openPane: () => {},
    t: key => key,
  }))
}

function mountRegistrations() {
  const slots = []
  const locales = []
  const snapshot = {
    current: null,
    routable: null,
    groups: [],
    failures: [],
    status: 'idle',
    pending: null,
    error: null,
  }
  const directory = {
    load: async () => snapshot,
    store: { subscribe: () => () => {}, getSnapshot: () => snapshot },
  }
  const scope = {
    slots: {
      inject(_name, callback) { return callback() },
      register(options, Component) {
        slots.push({ options, Component })
        return () => {}
      },
    },
    modelDirectories: { directoryFor: () => directory },
    remote: {
      commands: { execute: async () => ({ ok: true, value: undefined }) },
      models: {
        catalog: async () => ({
          ok: true,
          value: { groups: [], failures: [] },
        }),
      },
    },
  }
  const ctx = {
    effect(callback) { return callback() },
    locale: {
      register(namespace, dictionaries) {
        locales.push({ namespace, dictionaries })
        return () => {}
      },
    },
    inject(dependencies, callback) {
      // `remote.commands` / `remote.models` 是 Cordis 的命名空间服务；
      // 只声明 `remote` 时，读取 scope.remote.commands 会被运行时拒绝。
      assert.deepEqual(
        [...dependencies],
        ['remote', 'remote.commands', 'remote.models', 'modelDirectories'],
      )
      callback(scope)
    },
  }
  return { slots, locales, ctx, scope, snapshot }
}

test('the built client registers both model menu slots with shared directory injection', async () => {
  const client = await loadClient()
  assert.deepEqual([...client.inject], ['slots', 'locale'])
  assert.equal(typeof client.apply, 'function')

  const mounted = mountRegistrations()
  client.apply(mounted.ctx)
  assert.equal(mounted.locales.length, 1)
  assert.equal(mounted.locales[0].namespace, 'orchestrator')
  assert.equal(mounted.locales[0].dictionaries.zh.title, '双模型编排')
  assert.equal(mounted.locales[0].dictionaries.en.title, 'Two-model orchestration')
  assert.equal(mounted.slots.length, 2)

  const summary = mounted.slots.find(slot => slot.options.name === 'conversation.input.model.options')
  assert.equal(summary.options.id, 'orchestrator')
  assert.equal(summary.options.locale, 'orchestrator')
  const pane = mounted.slots.find(slot => slot.options.name === 'conversation.input.model.pane')
  assert.equal(pane.options.key, 'orchestrator')
  assert.equal(pane.options.locale, 'orchestrator')
  assert.equal(typeof pane.options.inject, 'function')

  const injected = pane.options.inject('session-1')
  assert.equal(typeof injected.modelStore.load, 'function')
  assert.equal(typeof injected.modelStore.subscribe, 'function')
  assert.equal(typeof injected.modelStore.getSnapshot, 'function')
  assert.equal(typeof injected.refreshCatalog, 'function')
  assert.equal(typeof injected.runCommand, 'function')
  assert.equal(await injected.modelStore.load(), mounted.snapshot)
  const unknown = await injected.runCommand('/orchestrator status')
  assert.equal(unknown.ok, false)
  assert.equal(unknown.text, 'The command was not recognized.')

  const freshCatalog = {
    groups: [{ id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }] }],
    failures: [{ id: 'anthropic', name: 'Anthropic', message: 'token expired' }],
  }
  mounted.scope.remote.models.catalog = async () => ({ ok: true, value: freshCatalog })
  assert.deepEqual(JSON.parse(JSON.stringify(await injected.refreshCatalog())), freshCatalog)
  mounted.scope.remote.models.catalog = async () => ({
    ok: false,
    error: { code: 'catalog/unavailable', message: 'offline' },
  })
  await assert.rejects(injected.refreshCatalog, /catalog\/unavailable: offline/)

  mounted.scope.remote.commands.execute = async () => ({
    ok: true,
    value: {
      commandId: 'cmd-1',
      result: { kind: 'success', text: 'Orchestrator enabled.\nWarning: smaller executor window.' },
    },
  })
  const enabled = await injected.runCommand('/orchestrator on')
  assert.equal(enabled.ok, true)
  assert.equal(enabled.text, 'Orchestrator enabled.\nWarning: smaller executor window.')
})

test('refreshCatalog prefers the shared catalog controller and surfaces its errors', async () => {
  const client = await loadClient()
  const mounted = mountRegistrations()
  const oldGroup = { id: 'old', name: 'Old', models: [] }
  const newGroup = { id: 'fresh', name: 'Fresh', models: [{ id: 'fresh-1', name: 'Fresh 1' }] }
  let snapshot = {
    current: null,
    routable: null,
    groups: [oldGroup],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  }
  const listeners = new Set()
  const directory = {
    load: async () => snapshot,
    store: {
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getSnapshot: () => snapshot,
    },
  }
  let refreshCalls = 0
  let failRefresh = false
  mounted.scope.modelDirectories.directoryFor = () => directory
  mounted.scope.modelDirectories.catalog = {
    refresh() {
      refreshCalls += 1
      snapshot = { ...snapshot, status: 'loading', error: null }
      for (const listener of [...listeners]) listener()
      queueMicrotask(() => {
        snapshot = failRefresh
          ? { ...snapshot, status: 'error', error: 'catalog offline' }
          : { ...snapshot, status: 'ready', groups: [newGroup], failures: [], error: null }
        for (const listener of [...listeners]) listener()
      })
    },
  }
  let remoteCalls = 0
  mounted.scope.remote.models.catalog = async () => {
    remoteCalls += 1
    return { ok: true, value: { groups: [], failures: [] } }
  }
  client.apply(mounted.ctx)
  const pane = mounted.slots.find(slot => slot.options.name === 'conversation.input.model.pane')
  const injected = pane.options.inject('session-refresh')

  const fresh = await injected.refreshCatalog()
  assert.equal(refreshCalls, 1)
  assert.equal(remoteCalls, 0)
  assert.equal(fresh.shared, true)
  assert.deepEqual(JSON.parse(JSON.stringify(fresh.groups)), [newGroup])
  assert.equal(listeners.size, 0)

  failRefresh = true
  await assert.rejects(injected.refreshCatalog, /catalog offline/)
  assert.equal(refreshCalls, 2)
  assert.equal(listeners.size, 0)
  assert.equal(snapshot.status, 'error')
})

test('menu summary and pane render without crashing in a no-effect React pass', async () => {
  const client = await loadClient()
  const mounted = mountRegistrations()
  client.apply(mounted.ctx)
  const summary = mounted.slots.find(slot => slot.options.name === 'conversation.input.model.options').Component
  const pane = mounted.slots.find(slot => slot.options.name === 'conversation.input.model.pane')
  const injected = pane.options.inject('session-1')

  const offView = makeView()
  const html = renderSummary(summary, offView)
  assert.match(html, /data-model-menu-pane="orchestrator"/)
  assert.match(html, /status\.off/)
  assert.match(html, /role="menuitem"/)

  const childHtml = renderSummary(summary, offView, { subagent: { child: true }, user: 'subagent' })
  assert.equal(childHtml, '')

  const onView = makeView({ enabled: true, nextRole: 'planner', lastRole: 'planner' })
  const onHtml = renderSummary(summary, onView)
  assert.match(onHtml, /status\.on/)

  const paneHtml = renderToStaticMarkup(React.createElement(pane.Component, {
    sessionId: 'session-1',
    useSession: selector => selector({ subagent: null }),
    useSessions: selector => selector({ byId: { 'session-1': { origin: 'root' } } }),
    useProjection: key => key === 'orchestrator' ? offView : null,
    locked: false,
    reportFailure: () => {},
    t: key => key,
    modelStore: injected.modelStore,
    refreshCatalog: injected.refreshCatalog,
    runCommand: injected.runCommand,
  }))
  assert.match(paneHtml, /class="dsh-orch-pane"/)
  assert.match(paneHtml, /loading/)
})
