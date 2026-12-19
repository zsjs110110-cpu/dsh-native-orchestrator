export const DEFAULT_CONFIG = Object.freeze({
  autoReview: true,
  maxHandoffsPerTurn: 6,
  frictionThreshold: 2,
  enforcePlannerReadOnly: true,
  maxExecutorStepsPerHandoff: 12,
  returnToPlannerOnUserMessage: true,
})

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`orchestrator config: ${name} must be a positive safe integer`)
  }
  return value
}

function nonNegativeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`orchestrator config: ${name} must be a non-negative safe integer`)
  }
  return value
}

function booleanFlag(value, name) {
  if (typeof value !== 'boolean') {
    throw new Error(`orchestrator config: ${name} must be a boolean`)
  }
  return value
}

/**
 * Validate the values supplied by the bundle's cordis.patch.yml.
 * Unknown keys are ignored so a future DSH config can carry extra fields.
 */
export function normalizeConfig(raw) {
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('orchestrator config must be an object')
  }
  return Object.freeze({
    autoReview: booleanFlag(raw.autoReview ?? DEFAULT_CONFIG.autoReview, 'autoReview'),
    maxHandoffsPerTurn: positiveInteger(
      raw.maxHandoffsPerTurn ?? DEFAULT_CONFIG.maxHandoffsPerTurn,
      'maxHandoffsPerTurn',
    ),
    frictionThreshold: positiveInteger(
      raw.frictionThreshold ?? DEFAULT_CONFIG.frictionThreshold,
      'frictionThreshold',
    ),
    enforcePlannerReadOnly: booleanFlag(
      raw.enforcePlannerReadOnly ?? DEFAULT_CONFIG.enforcePlannerReadOnly,
      'enforcePlannerReadOnly',
    ),
    maxExecutorStepsPerHandoff: nonNegativeInteger(
      raw.maxExecutorStepsPerHandoff ?? DEFAULT_CONFIG.maxExecutorStepsPerHandoff,
      'maxExecutorStepsPerHandoff',
    ),
    returnToPlannerOnUserMessage: booleanFlag(
      raw.returnToPlannerOnUserMessage ?? DEFAULT_CONFIG.returnToPlannerOnUserMessage,
      'returnToPlannerOnUserMessage',
    ),
  })
}
