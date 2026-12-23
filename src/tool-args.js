export const LIMITS = Object.freeze({
  plan: 12_000,
  reason: 2_000,
  summary: 12_000,
  trigger: 400,
  triggers: 16,
  criterion: 400,
  criteria: 16,
  waivers: 16,
  waiverField: 400,
  stageGate: 400,
  maxCandidates: 20,
  allowedExitCodes: 16,
  evidenceItem: 400,
  evidenceItems: 16,
  openItem: 400,
  openItems: 16,
})

function normalizeStringList(raw, fieldName, maxItems, maxLength, { dedupe = false } = {}) {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new Error(`${fieldName} must be an array of strings`)
  const items = []
  for (const entry of raw) {
    if (typeof entry !== 'string') throw new Error(`${fieldName} must be an array of strings`)
    const text = entry.trim()
    if (!text) continue
    if (text.length > maxLength) {
      throw new Error(`each entry in ${fieldName} must be at most ${maxLength} characters`)
    }
    if (dedupe && items.includes(text)) continue
    items.push(text)
  }
  if (items.length > maxItems) {
    throw new Error(`at most ${maxItems} entries are allowed in ${fieldName}`)
  }
  return items
}

function normalizeWaivers(raw) {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new Error('waivers must be an array of objects')
  const waivers = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('each waiver must be an object with criterion, baseline, observed, and reason')
    }
    const readRequired = (key) => {
      const value = typeof entry[key] === 'string' ? entry[key].trim() : ''
      if (!value) throw new Error(`waiver.${key} must be a non-empty string`)
      if (value.length > LIMITS.waiverField) {
        throw new Error(`waiver.${key} must be at most ${LIMITS.waiverField} characters`)
      }
      return value
    }
    const waiver = {
      criterion: readRequired('criterion'),
      baseline: readRequired('baseline'),
      observed: readRequired('observed'),
      reason: readRequired('reason'),
    }
    if (entry.evidence != null) {
      if (typeof entry.evidence !== 'string') {
        throw new Error('waiver.evidence must be a string')
      }
      const evidence = entry.evidence.trim()
      if (evidence) {
        if (evidence.length > LIMITS.waiverField) {
          throw new Error(`waiver.evidence must be at most ${LIMITS.waiverField} characters`)
        }
        waiver.evidence = evidence
      }
    }
    waivers.push(waiver)
  }
  if (waivers.length > LIMITS.waivers) {
    throw new Error(`at most ${LIMITS.waivers} waivers are allowed`)
  }
  return waivers
}

function normalizeAllowedExitCodes(raw) {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new Error('allowed_exit_codes must be an array of non-zero integers')
  const codes = []
  for (const item of raw) {
    if (!Number.isSafeInteger(item) || item === 0) {
      throw new Error('allowed_exit_codes must contain only non-zero safe integers')
    }
    if (!codes.includes(item)) codes.push(item)
  }
  if (codes.length > LIMITS.allowedExitCodes) {
    throw new Error(`at most ${LIMITS.allowedExitCodes} entries are allowed in allowed_exit_codes`)
  }
  return codes
}

export function normalizeHandoffArgs(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('orchestrator_handoff arguments must be an object')
  }
  const plan = typeof value.plan === 'string' ? value.plan.trim() : ''
  if (!plan) throw new Error('plan must be a non-empty string')
  if (plan.length > LIMITS.plan) {
    throw new Error(`plan is too long (${plan.length} chars; maximum ${LIMITS.plan})`)
  }

  const replanTriggers = normalizeStringList(
    value.replan_triggers,
    'replan_triggers',
    LIMITS.triggers,
    LIMITS.trigger,
  )

  const acceptanceCriteriaProvided = value.acceptance_criteria !== undefined
  const acceptanceCriteria = normalizeStringList(
    value.acceptance_criteria,
    'acceptance_criteria',
    LIMITS.criteria,
    LIMITS.criterion,
    { dedupe: true },
  )

  let maxCandidates = null
  if (value.max_candidates != null) {
    if (!Number.isSafeInteger(value.max_candidates) || value.max_candidates < 1 || value.max_candidates > LIMITS.maxCandidates) {
      throw new Error(`max_candidates must be an integer between 1 and ${LIMITS.maxCandidates}`)
    }
    maxCandidates = value.max_candidates
  }

  const waivers = normalizeWaivers(value.waivers)

  let stageGate = null
  if (value.stage_gate != null) {
    if (typeof value.stage_gate !== 'string') throw new Error('stage_gate must be a string')
    const trimmed = value.stage_gate.trim()
    if (trimmed.length > LIMITS.stageGate) {
      throw new Error(`stage_gate must be at most ${LIMITS.stageGate} characters`)
    }
    stageGate = trimmed || null
  }

  const allowedExitCodesProvided = value.allowed_exit_codes !== undefined
  const allowedExitCodes = normalizeAllowedExitCodes(value.allowed_exit_codes)

  let skipReview = false
  if (value.skip_review != null) {
    if (typeof value.skip_review !== 'boolean') throw new Error('skip_review must be a boolean')
    skipReview = value.skip_review
  }

  let clearOpenItems = false
  if (value.clear_open_items != null) {
    if (typeof value.clear_open_items !== 'boolean') throw new Error('clear_open_items must be a boolean')
    clearOpenItems = value.clear_open_items
  }

  return {
    plan,
    replanTriggers,
    skipReview,
    acceptanceCriteria,
    acceptanceCriteriaProvided,
    maxCandidates,
    waivers,
    stageGate,
    allowedExitCodes,
    allowedExitCodesProvided,
    clearOpenItems,
  }
}

export function normalizeReplanArgs(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('orchestrator_replan arguments must be an object')
  }
  const reason = typeof value.reason === 'string' ? value.reason.trim() : ''
  const summary = typeof value.summary === 'string' ? value.summary.trim() : ''
  if (!reason) throw new Error('reason must be a non-empty string')
  if (!summary) throw new Error('summary must be a non-empty string')
  if (reason.length > LIMITS.reason) {
    throw new Error(`reason is too long (${reason.length} chars; maximum ${LIMITS.reason})`)
  }
  if (summary.length > LIMITS.summary) {
    throw new Error(`summary is too long (${summary.length} chars; maximum ${LIMITS.summary})`)
  }

  let kind = 'replan'
  if (value.kind != null) {
    if (value.kind !== 'replan' && value.kind !== 'stage_complete') {
      throw new Error('kind must be "replan" or "stage_complete"')
    }
    kind = value.kind
  }

  const evidence = normalizeStringList(
    value.evidence,
    'evidence',
    LIMITS.evidenceItems,
    LIMITS.evidenceItem,
    { dedupe: true },
  )

  const openItems = normalizeStringList(
    value.open_items,
    'open_items',
    LIMITS.openItems,
    LIMITS.openItem,
    { dedupe: true },
  )

  return { reason, summary, kind, evidence, openItems }
}
