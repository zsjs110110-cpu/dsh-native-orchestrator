import assert from 'node:assert/strict'
import test from 'node:test'
import { parseOrchestratorCommand } from '../src/routes.js'

test('parseOrchestratorCommand supports config show, set, and reset', () => {
  assert.deepEqual(parseOrchestratorCommand('config'), { action: 'config', mode: 'show' })
  assert.deepEqual(parseOrchestratorCommand('config show'), { action: 'config', mode: 'show' })
  assert.deepEqual(parseOrchestratorCommand('config reset'), { action: 'config', mode: 'reset' })
  assert.deepEqual(
    parseOrchestratorCommand(
      'config set autoReview=false maxHandoffsPerTurn=8 frictionThreshold=3 '
      + 'enforcePlannerReadOnly=false maxExecutorStepsPerHandoff=0 '
      + 'returnToPlannerOnUserMessage=false '
      + 'plannerAllowedTools=mnemon_document_search,mnemon_recall,mnemon_document_search',
    ),
    {
      action: 'config',
      mode: 'set',
      patch: {
        autoReview: false,
        maxHandoffsPerTurn: 8,
        frictionThreshold: 3,
        enforcePlannerReadOnly: false,
        maxExecutorStepsPerHandoff: 0,
        returnToPlannerOnUserMessage: false,
        plannerAllowedTools: ['mnemon_document_search', 'mnemon_recall'],
      },
    },
  )
  assert.deepEqual(
    parseOrchestratorCommand('config set plannerAllowedTools='),
    { action: 'config', mode: 'set', patch: { plannerAllowedTools: [] } },
  )
})

test('parseOrchestratorCommand rejects malformed or out-of-range config values', () => {
  const bad = [
    ['config nope', /unknown config action/],
    ['config show extra', /config show takes no arguments/],
    ['config reset extra', /config reset takes no arguments/],
    ['config set', /needs at least one key=value/],
    ['config set autoReview=yes', /expected true or false/],
    ['config set maxHandoffsPerTurn=0', /expected a positive integer/],
    ['config set maxHandoffsPerTurn=-1', /non-negative integer/],
    ['config set maxExecutorStepsPerHandoff=-1', /non-negative integer/],
    ['config set maxExecutorStepsPerHandoff=1.5', /non-negative integer/],
    ['config set maxHandoffsPerTurn=9007199254740992', /too large/],
    ['config set unknownKey=1', /unknown config key/],
    ['config set autoReview=true autoReview=false', /duplicate config key/],
  ]
  for (const [raw, pattern] of bad) {
    assert.throws(() => parseOrchestratorCommand(raw), pattern, raw)
  }
})
