import { normalizeSelection } from '../routes.js'

export function cloneSelection(value) {
  return normalizeSelection(value)
}

export function selectionKey(selection) {
  return `${selection.provider}\u0000${selection.model}`
}

export function buildModelLookup(groups) {
  const lookup = new Map()
  for (const group of groups ?? []) {
    for (const model of group.models ?? []) {
      lookup.set(selectionKey({ provider: group.id, model: model.id }), { group, model })
    }
  }
  return lookup
}

export function selectionToken(selection) {
  return `${selection.provider}/${selection.model}${selection.reasoningEffort == null ? '' : `@${selection.reasoningEffort}`}`
}

export function selectionDisplay(selection, lookup, t) {
  if (selection == null) return { name: t('choose'), meta: null, full: t('choose') }
  const entry = lookup.get(selectionKey(selection))
  const name = entry?.model?.name ?? selection.model
  const efforts = entry?.model?.reasoning?.efforts
  let meta
  if (selection.reasoningEffort !== undefined) {
    meta = efforts?.find(effort => effort.id === selection.reasoningEffort)?.name
      ?? selection.reasoningEffort
  } else if (Array.isArray(efforts) && efforts.length > 0) {
    meta = t('picker.defaultEffortShort')
  } else if (entry !== undefined) {
    meta = t('picker.noEffortShort')
  } else {
    meta = selection.provider
  }
  return { name, meta, full: selectionToken(selection) }
}

export function filterModelGroups(groups, query) {
  const needle = query.trim().toLowerCase()
  const result = []
  for (const group of groups ?? []) {
    const models = (group.models ?? []).filter((model) => {
      if (!needle) return true
      return [group.name, group.id, model.name, model.id, model.description]
        .some(value => typeof value === 'string' && value.toLowerCase().includes(needle))
    })
    if (models.length > 0) result.push({ id: group.id, name: group.name, models })
  }
  return result
}

export function defaultEffortFor(lookup, selection) {
  if (selection == null) return undefined
  return lookup.get(selectionKey(selection))?.model?.reasoning?.defaultEffort
}

export function statusOf(view, t) {
  if (!view.enabled) return { label: t('status.off'), tone: 'off' }
  if (view.halted) return { label: t('status.pausedFailed'), tone: 'warn' }
  if (view.suspended) return { label: t('status.pausedManual'), tone: 'warn' }
  return { label: t('status.on'), tone: 'on' }
}

export function roleLabel(role, t) {
  if (role === 'planner') return t('role.planner')
  if (role === 'executor') return t('role.executor')
  return t('role.none')
}
