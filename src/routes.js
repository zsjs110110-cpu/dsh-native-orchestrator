export const COMMAND_NAME = 'orchestrator'
export const TOOL_HANDOFF = 'orchestrator_handoff'
export const TOOL_REPLAN = 'orchestrator_replan'
export const TOOL_COMPRESS = 'compress'
export const REVIEW_SOURCE = 'orchestrator:review'
export const FRICTION_SOURCE = 'orchestrator:friction'
export const CHECKPOINT_SOURCE = 'orchestrator:checkpoint'
export const PLANNER_READ_ONLY_CODE = 'ORCHESTRATOR_PLANNER_READ_ONLY'
export const PLANNER_READ_ONLY_ERROR_NAME = 'OrchestratorPlannerReadOnlyError'

export const USAGE = [
  'Usage:',
  '  /orchestrator on planner=<provider>/<model>[@<effort>] executor=<provider>/<model>[@<effort>]',
  '  /orchestrator on   (reuse saved routes and restart from Planner)',
  '  /orchestrator off',
  '  /orchestrator status',
].join('\n')

/** Return a plain copy of a valid model selection, or null for anything else. */
export function normalizeSelection(value) {
  if (value === null || typeof value !== 'object') return null
  const { provider, model, reasoningEffort } = value
  if (typeof provider !== 'string' || provider.length === 0) return null
  if (typeof model !== 'string' || model.length === 0) return null
  if (reasoningEffort === undefined) return { provider, model }
  if (typeof reasoningEffort !== 'string' || reasoningEffort.length === 0) return null
  return { provider, model, reasoningEffort }
}

export function selectionEquals(a, b) {
  if (a == null || b == null) return a == null && b == null
  return a.provider === b.provider
    && a.model === b.model
    && (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null)
}

export function formatRoute(route) {
  if (route == null) return '(not set)'
  return `${route.provider}/${route.model}${route.reasoningEffort ? `@${route.reasoningEffort}` : ''}`
}

/**
 * Parse one `<provider>/<model>[@<effort>]` token.
 * Provider ids cannot contain `/`; model ids may. The last `@` is always the
 * effort separator, so a model id that itself contains `@` cannot be expressed
 * with this syntax (documented in README).
 */
export function parseRouteToken(token) {
  if (typeof token !== 'string' || token.length === 0 || /\s/.test(token)) {
    throw new Error('route must look like <provider>/<model>[@<effort>]')
  }
  const slash = token.indexOf('/')
  if (slash <= 0 || slash === token.length - 1) {
    throw new Error(`invalid route "${token}": expected <provider>/<model>[@<effort>]`)
  }
  const provider = token.slice(0, slash)
  let model = token.slice(slash + 1)
  let reasoningEffort
  const at = model.lastIndexOf('@')
  if (at !== -1) {
    if (at === 0 || at === model.length - 1) {
      throw new Error(`invalid route "${token}": expected <provider>/<model>[@<effort>]`)
    }
    reasoningEffort = model.slice(at + 1)
    model = model.slice(0, at)
  }
  if (!model) throw new Error(`invalid route "${token}": expected <provider>/<model>[@<effort>]`)
  const route = { provider, model }
  if (reasoningEffort !== undefined) route.reasoningEffort = reasoningEffort
  return route
}

/**
 * Parse the verbatim text following `/orchestrator`.
 * Throws an Error with a user-readable message on invalid input.
 */
export function parseOrchestratorCommand(rawInput) {
  const tokens = String(rawInput ?? '').trim().split(/\s+/).filter(Boolean)
  const verb = tokens.shift()
  if (!verb) throw new Error(USAGE)

  if (verb === 'on') {
    if (tokens.length === 0) return { action: 'on', planner: null, executor: null }
    const routes = {}
    for (const token of tokens) {
      const eq = token.indexOf('=')
      if (eq <= 0) throw new Error(`invalid argument "${token}"\n${USAGE}`)
      const key = token.slice(0, eq)
      if (key !== 'planner' && key !== 'executor') {
        throw new Error(`unknown option "${key}"\n${USAGE}`)
      }
      if (Object.hasOwn(routes, key)) throw new Error(`duplicate option "${key}"\n${USAGE}`)
      routes[key] = parseRouteToken(token.slice(eq + 1))
    }
    if (!routes.planner || !routes.executor) {
      throw new Error(`provide both planner= and executor=, or neither\n${USAGE}`)
    }
    return { action: 'on', planner: routes.planner, executor: routes.executor }
  }

  if (verb === 'off' || verb === 'status') {
    if (tokens.length > 0) throw new Error(`/${COMMAND_NAME} ${verb} takes no arguments\n${USAGE}`)
    return { action: verb }
  }

  throw new Error(`unknown subcommand "${verb}"\n${USAGE}`)
}

export function sameModelDifferentEffort(planner, executor) {
  return planner != null
    && executor != null
    && planner.provider === executor.provider
    && planner.model === executor.model
    && (planner.reasoningEffort ?? null) !== (executor.reasoningEffort ?? null)
}
