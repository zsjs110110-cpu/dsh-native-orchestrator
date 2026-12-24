import assert from 'node:assert/strict'
import test from 'node:test'
import { LIMITS, normalizeHandoffArgs, normalizeReplanArgs } from '../src/tool-args.js'
import { Config, normalizeConfig } from '../src/config.js'

test('handoff arguments are trimmed and defaulted', () => {
  assert.deepEqual(normalizeHandoffArgs({ plan: '  do it  ' }), {
    plan: 'do it',
    replanTriggers: [],
    skipReview: false,
    acceptanceCriteria: [],
    acceptanceCriteriaProvided: false,
    maxCandidates: null,
    waivers: [],
    stageGate: null,
    allowedExitCodes: [],
    allowedExitCodesProvided: false,
    clearOpenItems: false,
  })
  assert.deepEqual(normalizeHandoffArgs({
    plan: '1. inspect\n2. change\n3. test',
    replan_triggers: [' API differs ', '', 'two failures'],
    acceptance_criteria: [' count <= 100 ', 'count <= 100', ' save baseline '],
    max_candidates: 2,
    waivers: [{
      criterion: ' count <= 100 ',
      baseline: ' 100 ',
      observed: ' 101 ',
      reason: ' reused island ',
      evidence: ' diff.png ',
    }],
    stage_gate: ' after baseline scan ',
    allowed_exit_codes: [1, 1, 2],
    clear_open_items: true,
    skip_review: true,
  }), {
    plan: '1. inspect\n2. change\n3. test',
    replanTriggers: ['API differs', 'two failures'],
    skipReview: true,
    acceptanceCriteria: ['count <= 100', 'save baseline'],
    acceptanceCriteriaProvided: true,
    maxCandidates: 2,
    waivers: [{
      criterion: 'count <= 100',
      baseline: '100',
      observed: '101',
      reason: 'reused island',
      evidence: 'diff.png',
    }],
    stageGate: 'after baseline scan',
    allowedExitCodes: [1, 2],
    allowedExitCodesProvided: true,
    clearOpenItems: true,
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
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', max_candidates: 0 }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', max_candidates: LIMITS.maxCandidates + 1 }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', allowed_exit_codes: [0] }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', waivers: [{ criterion: 'c', baseline: '1', observed: '2' }] }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', stage_gate: 123 }))
  assert.throws(() => normalizeHandoffArgs({ plan: 'x', clear_open_items: 'yes' }))
})

test('replan arguments validate both required strings', () => {
  assert.deepEqual(normalizeReplanArgs({ reason: ' blocked ', summary: ' did X; saw Y ' }), {
    reason: 'blocked',
    summary: 'did X; saw Y',
    kind: 'replan',
    evidence: [],
    openItems: [],
  })
  assert.deepEqual(normalizeReplanArgs({
    kind: 'stage_complete',
    reason: ' scan done ',
    summary: ' count=101 ',
    evidence: [' report.json ', 'report.json'],
    open_items: [' count=101 exceeds <=100 '],
  }), {
    reason: 'scan done',
    summary: 'count=101',
    kind: 'stage_complete',
    evidence: ['report.json'],
    openItems: ['count=101 exceeds <=100'],
  })
  assert.throws(() => normalizeReplanArgs(null))
  assert.throws(() => normalizeReplanArgs({ reason: '', summary: 'x' }))
  assert.throws(() => normalizeReplanArgs({ reason: 'x', summary: '  ' }))
  assert.throws(() => normalizeReplanArgs({ reason: 'x', summary: 'y', kind: 'invalid' }))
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

test('Config is a Standard Schema that applies defaults and reports invalid fields', async () => {
  const defaults = await Config['~standard'].validate(undefined)
  assert.equal(defaults.issues, undefined)
  assert.deepEqual(defaults.value, normalizeConfig({}))

  const partial = await Config['~standard'].validate({
    autoReview: false,
    maxHandoffsPerTurn: 3,
    plannerAllowedTools: [' mnemon_document_search '],
    futureKey: 'kept',
  })
  assert.equal(partial.issues, undefined)
  assert.equal(partial.value.autoReview, false)
  assert.equal(partial.value.maxHandoffsPerTurn, 3)
  assert.deepEqual(partial.value.plannerAllowedTools, ['mnemon_document_search'])
  assert.equal(partial.value.maxExecutorStepsPerHandoff, 24)
  assert.equal(partial.value.futureKey, 'kept')

  for (const invalid of [
    { maxHandoffsPerTurn: 0 },
    { frictionThreshold: 0 },
    { maxExecutorStepsPerHandoff: -1 },
    { autoReview: 'true' },
    { plannerAllowedTools: [''] },
  ]) {
    const result = await Config['~standard'].validate(invalid)
    assert.ok(Array.isArray(result.issues) && result.issues.length > 0, JSON.stringify(invalid))
  }
})
