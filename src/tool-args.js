export const LIMITS = Object.freeze({
  plan: 12_000,
  reason: 2_000,
  summary: 12_000,
  trigger: 400,
  triggers: 16,
})

export function normalizeHandoffArgs(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('orchestrator_handoff arguments must be an object')
  }
  const plan = typeof value.plan === 'string' ? value.plan.trim() : ''
  if (!plan) throw new Error('plan must be a non-empty string')
  if (plan.length > LIMITS.plan) {
    throw new Error(`plan is too long (${plan.length} chars; maximum ${LIMITS.plan})`)
  }

  const rawTriggers = value.replan_triggers ?? []
  if (!Array.isArray(rawTriggers)) throw new Error('replan_triggers must be an array of strings')
  const replanTriggers = []
  for (const item of rawTriggers) {
    if (typeof item !== 'string') throw new Error('replan_triggers must be an array of strings')
    const trigger = item.trim()
    if (!trigger) continue
    if (trigger.length > LIMITS.trigger) {
      throw new Error(`each replan trigger must be at most ${LIMITS.trigger} characters`)
    }
    replanTriggers.push(trigger)
  }
  if (replanTriggers.length > LIMITS.triggers) {
    throw new Error(`at most ${LIMITS.triggers} replan triggers are allowed`)
  }

  let skipReview = false
  if (value.skip_review != null) {
    if (typeof value.skip_review !== 'boolean') throw new Error('skip_review must be a boolean')
    skipReview = value.skip_review
  }
  return { plan, replanTriggers, skipReview }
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
  return { reason, summary }
}
