import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyToolResult,
  extractExitCode,
  extractJobId,
} from '../src/tool-result.js'

test('extractExitCode reads durable-safe structured fields and never parses live value or text', () => {
  assert.equal(extractExitCode({ meta: { exitCode: 7 } }), 7)
  assert.equal(extractExitCode({ message: { meta: { exit_code: 3 } } }), 3)
  assert.equal(extractExitCode({ exit_code: 4 }), 4)
  // DSH 0.3.0-rc.4 的 live value.exitCode 是 execution-local，会话事件里没有它，
  // 若从这里读取，实时摩擦计数和重放就会不一致。
  assert.equal(extractExitCode({ value: { kind: 'foreground', exitCode: 1 }, content: [] }), null)
  // 不从 stdout/stderr 等自由文本猜 exit code。
  assert.equal(extractExitCode({ content: [{ type: 'text', text: 'exit code: 2' }] }), null)
  assert.equal(extractExitCode({ meta: { exitCode: '2' } }), null)
})

test('extractJobId reads structured meta identifiers and ignores blanks', () => {
  assert.equal(extractJobId({ meta: { jobId: 'job-7' } }), 'job-7')
  assert.equal(extractJobId({ message: { meta: { terminal_id: ' term-2 ' } } }), 'term-2')
  assert.equal(extractJobId({ meta: { jobId: '   ' } }), null)
})

test('classifyToolResult honors allowed non-zero exits and deduplicates failed jobs', () => {
  const allowed = classifyToolResult(
    { isError: false, meta: { exitCode: 2, jobId: 'job-allow' } },
    { allowedExitCodes: [2] },
  )
  assert.deepEqual(allowed, { outcome: 'ok', exitCode: 2, jobId: 'job-allow' })

  const failed = classifyToolResult(
    { isError: false, meta: { exitCode: 1, jobId: 'job-1' } },
  )
  assert.deepEqual(failed, {
    outcome: 'failure',
    failureKind: 'process_exit',
    exitCode: 1,
    jobId: 'job-1',
  })

  const duplicate = classifyToolResult(
    { isError: false, meta: { exitCode: 1, jobId: 'job-1' } },
    { seenFailedJobIds: ['job-1'] },
  )
  assert.equal(duplicate.outcome, 'duplicate_failure')
  assert.equal(duplicate.failureKind, 'process_exit')
})

test('classifyToolResult leaves a successful process without durable exit metadata alone', () => {
  assert.deepEqual(
    classifyToolResult({ isError: false, value: { exitCode: 1 }, meta: { cwd: 'F:/x' }, content: [] }),
    { outcome: 'ok', exitCode: null, jobId: null },
  )
  assert.deepEqual(
    classifyToolResult({ isError: true, error: { code: 'TOOL_FAILED' }, content: [] }),
    { outcome: 'failure', failureKind: 'tool_error', exitCode: null, jobId: null },
  )
})
