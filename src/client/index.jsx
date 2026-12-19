import { h } from './jsx.js'
import { NS, zh, en } from './locales.js'
import { OrchestratorPane } from './OrchestratorPane.jsx'
import { OrchestratorSummary } from './OrchestratorSummary.jsx'

export const inject = ['slots', 'locale']

// DSH 0.3.0-rc.4 的 ModelDirectoryResolver 没有公开 refresh；但它的共享目录控制器
// 带 refresh()。有它就复用共享目录（原生菜单也会更新），没有就退回直接请求。
function waitForSharedCatalogRefresh(directory, catalog) {
  return new Promise((resolve, reject) => {
    let settled = false
    let unsubscribe = () => {}
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubscribe()
      if (error != null) reject(error)
      else resolve(value)
    }
    const inspect = () => {
      const state = directory.store.getSnapshot()
      if (state.status === 'ready' || state.status === 'selecting') {
        finish(null, { groups: state.groups, failures: state.failures, shared: true })
      } else if (state.status === 'error') {
        finish(new Error(state.error ?? 'The model catalog could not be loaded.'))
      }
    }
    const timer = setTimeout(() => {
      finish(new Error('Timed out waiting for the model catalog to refresh.'))
    }, 30000)
    try {
      const pending = catalog.refresh()
      if (pending != null && typeof pending.then === 'function') {
        Promise.resolve(pending).catch(error => finish(error))
      }
    } catch (error) {
      finish(error)
      return
    }
    unsubscribe = directory.store.subscribe(inspect)
    inspect()
  })
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.locale.register(NS, { zh, en }),
    'dsh-native-orchestrator: client dictionaries',
  )

  // Cordis 的服务按访问路径鉴权：只 inject 'remote' 时，读取 remote.commands /
  // remote.models 仍会被拒绝。这里必须连具体命名空间一起声明。
  ctx.inject(['remote', 'remote.commands', 'remote.models', 'modelDirectories'], (scope) => {
    scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
      name: 'conversation.input.model.options',
      id: 'orchestrator',
      locale: NS,
    }, OrchestratorSummary))

    scope.slots.inject('conversation.input.model.pane', () => scope.slots.register({
      name: 'conversation.input.model.pane',
      key: 'orchestrator',
      locale: NS,
      inject: (sessionId) => {
        const directory = scope.modelDirectories.directoryFor(sessionId)
        return {
          modelStore: {
            load: () => directory.load(),
            subscribe: listener => directory.store.subscribe(listener),
            getSnapshot: () => directory.store.getSnapshot(),
          },
          refreshCatalog: async () => {
            const catalog = scope.modelDirectories?.catalog
            if (catalog != null && typeof catalog.refresh === 'function') {
              return await waitForSharedCatalogRefresh(directory, catalog)
            }
            const result = await scope.remote.models.catalog()
            if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
            if (result.value == null) throw new Error('The model catalog response was empty.')
            return {
              groups: result.value.groups ?? [],
              failures: result.value.failures ?? [],
            }
          },
          runCommand: async (line) => {
            const result = await scope.remote.commands.execute(sessionId, line, [])
            if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
            if (result.value === undefined) {
              return { ok: false, text: 'The command was not recognized.' }
            }
            if (result.value.result.kind === 'error') {
              return { ok: false, text: result.value.result.text ?? 'The command failed.' }
            }
            return { ok: true, text: result.value.result.text ?? '' }
          },
        }
      },
    }, OrchestratorPane))
  })
}
