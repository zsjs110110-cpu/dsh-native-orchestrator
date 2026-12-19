export const DEFAULT_CONFIG = Object.freeze({
  autoReview: true,
  maxHandoffsPerTurn: 6,
  frictionThreshold: 2,
})

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`orchestrator config: ${name} must be a positive safe integer`)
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
  const autoReview = raw.autoReview ?? DEFAULT_CONFIG.autoReview
  if (typeof autoReview !== 'boolean') {
    throw new Error('orchestrator config: autoReview must be a boolean')
  }
  return Object.freeze({
    autoReview,
    maxHandoffsPerTurn: positiveInteger(
      raw.maxHandoffsPerTurn ?? DEFAULT_CONFIG.maxHandoffsPerTurn,
      'maxHandoffsPerTurn',
    ),
    frictionThreshold: positiveInteger(
      raw.frictionThreshold ?? DEFAULT_CONFIG.frictionThreshold,
      'frictionThreshold',
    ),
  })
}
