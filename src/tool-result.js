import { PLANNER_READ_ONLY_CODE } from './routes.js'

function candidateContainers(payload) {
  if (payload == null || typeof payload !== 'object') return []
  return [
    payload,
    payload.result,
    payload.metadata,
    payload.details,
    // DSH's durable `tool/result` event carries `meta`; live results have the
    // same field. Its `value` (which may contain exitCode for background
    // commands) is execution-local and is intentionally NOT persisted, so we
    // must not read it here or live and replay would disagree.
    payload.meta,
    payload.message,
    payload.message?.metadata,
    payload.message?.details,
    payload.message?.meta,
  ].filter(item => item != null && typeof item === 'object')
}

/**
 * Extract a structured integer exit code from a Host tool result.
 * Deliberately never parses free-form stdout/stderr text.
 */
export function extractExitCode(payload) {
  for (const container of candidateContainers(payload)) {
    for (const key of ['exitCode', 'exit_code']) {
      if (Object.hasOwn(container, key) && Number.isSafeInteger(container[key])) {
        return container[key]
      }
    }
  }
  return null
}

/**
 * Extract a structured job/terminal identifier so duplicate notifications for
 * the same failing job are counted only once.
 */
export function extractJobId(payload) {
  for (const container of candidateContainers(payload)) {
    for (const key of ['jobId', 'job_id', 'terminalId', 'terminal_id']) {
      const value = container[key]
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed) return trimmed
      }
    }
  }
  return null
}

export function isPlannerReadOnlyDenial(payload) {
  return payload?.error?.code === PLANNER_READ_ONLY_CODE
    || payload?.error?.info?.code === PLANNER_READ_ONLY_CODE
}

export function isExpectedNonZero(payload, exitCode, allowedExitCodes) {
  if (exitCode == null || exitCode === 0) return false
  for (const container of candidateContainers(payload)) {
    if (container.expectedExitCode === true) return true
  }
  return Array.isArray(allowedExitCodes) && allowedExitCodes.includes(exitCode)
}

/**
 * Shared pure classifier used by both `src/plugin.js` (live `tools/result`)
 * and `src/projection.js` (session event replay) so friction counting always
 * agrees across live execution and replay.
 */
export function classifyToolResult(payload, options = {}) {
  const {
    isControlTool = false,
    allowedExitCodes = [],
    seenFailedJobIds = [],
    jobId: linkedJobId = null,
    exitCode: linkedExitCode = null,
  } = options

  const exitCode = Number.isSafeInteger(linkedExitCode) ? linkedExitCode : extractExitCode(payload)
  const jobId = (typeof linkedJobId === 'string' && linkedJobId.trim() !== '')
    ? linkedJobId.trim()
    : extractJobId(payload)

  if (isControlTool || isPlannerReadOnlyDenial(payload)) {
    return { outcome: 'ignored', exitCode, jobId }
  }

  const isToolError = payload?.isError === true
    || payload?.message?.isError === true
    || payload?.error != null

  if (isToolError) {
    if (jobId != null && seenFailedJobIds.includes(jobId)) {
      return { outcome: 'duplicate_failure', failureKind: 'tool_error', exitCode, jobId }
    }
    return { outcome: 'failure', failureKind: 'tool_error', exitCode, jobId }
  }

  if (exitCode != null && exitCode !== 0) {
    if (isExpectedNonZero(payload, exitCode, allowedExitCodes)) {
      return { outcome: 'ok', exitCode, jobId }
    }
    if (jobId != null && seenFailedJobIds.includes(jobId)) {
      return { outcome: 'duplicate_failure', failureKind: 'process_exit', exitCode, jobId }
    }
    return { outcome: 'failure', failureKind: 'process_exit', exitCode, jobId }
  }

  return { outcome: 'ok', exitCode, jobId }
}
