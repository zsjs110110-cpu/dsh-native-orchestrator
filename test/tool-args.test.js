import assert from 'node:assert/strict'
import test from 'node:test'
import { LIMITS, normalizeHandoffArgs, normalizeReplanArgs } from '../src/tool-args.js'
import { normalizeConfig } from '../src/config.js'

test('handoff arguments are trimmed and defaulted', () => {
  assert.deepEqual(normalizeHandoffArgs({ plan: '  do it  ' }), {
    plan: 'do it',
    replanTriggers: [],
    skipReview: false,
  })
  assert.deepEqual(normalizeHandoffArgs({
    plan: '1. inspect\n2. change\n3. test',
    replan_triggers: [' API differs ', '', 'two failures'],
    skip_review: true,
  }), {
    plan: '1. inspect\n2. change\n3. test',
    replanTriggers: ['API differs', 'two failures'],
    skipReview: true,
  })
})

test('handoff arguments reject invalid values', () => {
  assert.throws(() => normalizeHandoffArgs(null))
  assert.throws(() => normalizeHandoffArgs([]))
  assert.throws(() => normalizeHandoffArgs({ plan: '   ' }), /plan/)
  assert.throws(() => normalizeHandoffArgs({ plan: 'x'.repeat(LIMITS.plan + 1) }), /too long/)
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', replan_triggers: 'nope' }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', replan_triggers: [3] }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', replan_triggers: ['x'.repeat(LIMITS.trigger + 1)] }))
  assert.throws(() => normalizeHandoffArgs({
    plan: 'x',
    replan_triggers: Array.from({ length: LIMITS.triggers + 1 }, (_, i) => `t${i}`),
  }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', skip_review: 'yes' }))
})

test('replan arguments validate both required strings', () => {
  assert.deepEqual(normalizeReplanArgs({ reason: ' blocked ', summary: ' did X; saw Y ' }), {
    reason: 'blocked',
    summary: 'did X; saw Y',
  })
  assert.throws(() => normalizeReplanArgs(null))
  assert.throws(() => normalizeReplanArgs({ reason: '', summary: 'x' }))
  assert.throws(() => normalizeReplanArgs({ reason: 'x', summary: '  ' }))
  assert.throws(() => normalizeReplanArgs({ reason: 'x'.repeat(LIMITS.reason + 1), summary: 'x' }))
  assert.throws(() => normalizeReplanArgs({ reason: 'x', summary: 'x'.repeat(LIMITS.summary + 1) }))
})

test('config defaults apply and invalid config fails', () => {
  assert.deepEqual(normalizeConfig({}), {
    autoReview: true,
    maxHandoffsPerTurn: 6,
    frictionThreshold: 2,
    enforcePlannerReadOnly: true,
    maxExecutorStepsPerHandoff: 24,
    returnToPlannerOnUserMessage: true,
    plannerAllowedTools: [],
  })
  assert.deepEqual(normalizeConfig({
    autoReview: false,
    maxHandoffsPerTurn: 3,
    frictionThreshold: 4,
    enforcePlannerReadOnly: false,
    maxExecutorStepsPerHandoff: 0,
    returnToPlannerOnUserMessage: false,
    plannerAllowedTools: [' mnemon_document_search ', 'mnemon_recall', 'mnemon_recall'],
    futureKey: 'ignored',
  }), {
    autoReview: false,
    maxHandoffsPerTurn: 3,
    frictionThreshold: 4,
    enforcePlannerReadOnly: false,
    maxExecutorStepsPerHandoff: 0,
    returnToPlannerOnUserMessage: false,
    plannerAllowedTools: ['mnemon_document_search', 'mnemon_recall'],
  })
  assert.deepEqual(normalizeConfig({ plannerAllowedTools: [] }).plannerAllowedTools, [])
  assert.throws(() => normalizeConfig({ autoReview: 'yes' }))
  assert.throws(() => normalizeConfig({ maxHandoffsPerTurn: 0 }))
  assert.throws(() => normalizeConfig({ frictionThreshold: 1.5 }))
  assert.throws(() => normalizeConfig({ enforcePlannerReadOnly: 'true' }))
  assert.throws(() => normalizeConfig({ maxExecutorStepsPerHandoff: -1 }))
  assert.throws(() => normalizeConfig({ maxExecutorStepsPerHandoff: 2.5 }))
  assert.throws(() => normalizeConfig({ returnToPlannerOnUserMessage: 1 }))
  assert.throws(() => normalizeConfig({ plannerAllowedTools: 'mnemon_document_search' }))
  assert.throws(() => normalizeConfig({ plannerAllowedTools: [''] }))
  assert.throws(() => normalizeConfig({ plannerAllowedTools: [1] }))
  assert.throws(() => normalizeConfig([]))
})
