import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatRoute,
  normalizeSelection,
  parseOrchestratorCommand,
  parseRouteToken,
  sameModelDifferentEffort,
  selectionEquals,
} from '../src/routes.js'

test('parseRouteToken accepts provider/model and optional effort', () => {
  assert.deepEqual(parseRouteToken('openai/gpt-5'), { provider: 'openai', model: 'gpt-5' })
  assert.deepEqual(parseRouteToken('openrouter/anthropic/claude@high'), {
    provider: 'openrouter',
    model: 'anthropic/claude',
    reasoningEffort: 'high',
  })
  assert.deepEqual(parseRouteToken('p/m@low'), { provider: 'p', model: 'm', reasoningEffort: 'low' })
})

test('parseRouteToken rejects malformed routes', () => {
  for (const token of ['', 'no-slash', '/model', 'provider/', 'provider/model@', 'provider/@high', 'a b/c']) {
    assert.throws(() => parseRouteToken(token), /route|expected/i, token)
  }
})

test('parseOrchestratorCommand handles on reuse and explicit routes', () => {
  assert.deepEqual(parseOrchestratorCommand(' on '), { action: 'on', planner: null, executor: null })
  assert.deepEqual(
    parseOrchestratorCommand('on executor=a/b@low planner=c/d@high'),
    {
      action: 'on',
      planner: { provider: 'c', model: 'd', reasoningEffort: 'high' },
      executor: { provider: 'a', model: 'b', reasoningEffort: 'low' },
    },
  )
  assert.deepEqual(parseOrchestratorCommand('off'), { action: 'off' })
  assert.deepEqual(parseOrchestratorCommand('status'), { action: 'status' })
})

test('parseOrchestratorCommand rejects malformed invocations', () => {
  for (const input of [
    '',
    'unknown',
    'on planner=a/b',
    'on planner=a/b executor=a/b extra=1',
    'on planner=a/b planner=c/d',
    'on planner=a/b executor=',
    'on planner=a/b executor=a/b@',
    'off now',
    'status please',
  ]) {
    assert.throws(() => parseOrchestratorCommand(input), Error, input)
  }
})

test('selection equality uses provider, model and effort', () => {
  assert.equal(selectionEquals(null, null), true)
  assert.equal(selectionEquals(null, { provider: 'a', model: 'b' }), false)
  const base = { provider: 'a', model: 'b' }
  assert.equal(selectionEquals(base, { provider: 'a', model: 'b' }), true)
  assert.equal(selectionEquals(base, { provider: 'a', model: 'b', reasoningEffort: 'high' }), false)
  assert.equal(
    selectionEquals(
      { provider: 'a', model: 'b', reasoningEffort: 'high' },
      { provider: 'a', model: 'b', reasoningEffort: 'high' },
    ),
    true,
  )
  assert.equal(selectionEquals(base, { provider: 'c', model: 'b' }), false)
  assert.equal(selectionEquals(base, { provider: 'a', model: 'c' }), false)
})

test('normalizeSelection returns plain copies and rejects invalid values', () => {
  const source = { provider: 'a', model: 'b', reasoningEffort: 'high', extra: true }
  const normalized = normalizeSelection(source)
  assert.deepEqual(normalized, { provider: 'a', model: 'b', reasoningEffort: 'high' })
  assert.notEqual(normalized, source)
  assert.equal(normalizeSelection(null), null)
  assert.equal(normalizeSelection({ provider: '', model: 'b' }), null)
  assert.equal(normalizeSelection({ provider: 'a', model: 'b', reasoningEffort: '' }), null)
  assert.equal(normalizeSelection('a/b'), null)
})

test('formatRoute and sameModelDifferentEffort describe the saved selection', () => {
  assert.equal(formatRoute({ provider: 'a', model: 'b' }), 'a/b')
  assert.equal(formatRoute({ provider: 'a', model: 'b', reasoningEffort: 'high' }), 'a/b@high')
  assert.equal(formatRoute(null), '(not set)')
  assert.equal(
    sameModelDifferentEffort(
      { provider: 'a', model: 'b', reasoningEffort: 'high' },
      { provider: 'a', model: 'b', reasoningEffort: 'low' },
    ),
    true,
  )
  assert.equal(
    sameModelDifferentEffort(
      { provider: 'a', model: 'b', reasoningEffort: 'high' },
      { provider: 'a', model: 'b', reasoningEffort: 'high' },
    ),
    false,
  )
  assert.equal(
    sameModelDifferentEffort(
      { provider: 'a', model: 'b' },
      { provider: 'c', model: 'b' },
    ),
    false,
  )
})
