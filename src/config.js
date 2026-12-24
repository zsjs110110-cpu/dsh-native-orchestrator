import { z } from 'zod'

export const DEFAULT_CONFIG = Object.freeze({
  autoReview: true,
  maxHandoffsPerTurn: 6,
  frictionThreshold: 2,
  enforcePlannerReadOnly: true,
  maxExecutorStepsPerHandoff: 24,
  returnToPlannerOnUserMessage: true,
  plannerAllowedTools: Object.freeze([]),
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

function toolNameList(value, name) {
  if (!Array.isArray(value)) {
    throw new Error(`orchestrator config: ${name} must be an array of non-empty strings`)
  }
  const names = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new Error(`orchestrator config: ${name} must be an array of non-empty strings`)
    }
    const toolName = item.trim()
    if (!names.includes(toolName)) names.push(toolName)
  }
  return Object.freeze(names)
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
    plannerAllowedTools: toolNameList(
      raw.plannerAllowedTools ?? DEFAULT_CONFIG.plannerAllowedTools,
      'plannerAllowedTools',
    ),
  })
}

/**
 * Runtime schema shown to DSH and used by ConfigEditor before a profile write.
 * `normalizeConfig` remains the single source of truth for defaults and
 * trimming; this schema mirrors its accepted shapes so the editor can reject
 * invalid profile patches before they are persisted.
 */
export const Config = z.preprocess(
  value => (value == null ? {} : value),
  z.object({
    autoReview: z.boolean().nullish().transform(value => value ?? DEFAULT_CONFIG.autoReview),
    maxHandoffsPerTurn: z.number().int().positive().nullish()
      .transform(value => value ?? DEFAULT_CONFIG.maxHandoffsPerTurn),
    frictionThreshold: z.number().int().positive().nullish()
      .transform(value => value ?? DEFAULT_CONFIG.frictionThreshold),
    enforcePlannerReadOnly: z.boolean().nullish()
      .transform(value => value ?? DEFAULT_CONFIG.enforcePlannerReadOnly),
    maxExecutorStepsPerHandoff: z.number().int().nonnegative().nullish()
      .transform(value => value ?? DEFAULT_CONFIG.maxExecutorStepsPerHandoff),
    returnToPlannerOnUserMessage: z.boolean().nullish()
      .transform(value => value ?? DEFAULT_CONFIG.returnToPlannerOnUserMessage),
    plannerAllowedTools: z.array(z.string().trim().min(1)).nullish()
      .transform(value => value ?? DEFAULT_CONFIG.plannerAllowedTools),
  }).passthrough(),
)
