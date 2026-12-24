import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOrchestratorEvent, initialOrchestratorState, makeOrchestratorProjection } from '../src/projection.js'
import {
  PROTOCOL_TEXT,
  buildCheckpointMessage,
  buildFrictionMessage,
  buildOrchestratorContext,
  buildProtocolText,
  buildReviewMessage,
  describeOrchestratorStatus,
  shouldEchoActivePlan,
} from '../src/protocol.js'
import { TOOL_HANDOFF, TOOL_REPLAN } from '../src/routes.js'

const CONFIG = Object.freeze({
  autoReview: true,
  maxHandoffsPerTurn: 6,
  frictionThreshold: 2,
  enforcePlannerReadOnly: true,
  maxExecutorStepsPerHandoff: 12,
  returnToPlannerOnUserMessage: true,
})
const projection = makeOrchestratorProjection(CONFIG)
const viewOf = projection.wire.view

const PLANNER = { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' }
const EXECUTOR = { provider: 'anthropic', model: 'claude-sonnet', reasoningEffort: 'medium' }

function applyAll(state, events) {
  return events.reduce((current, event) => applyOrchestratorEvent(current, event), state)
}

function enabledState() {
  return applyAll(initialOrchestratorState(), [
    {
      type: 'command/run',
      data: {
        commandId: 'c1',
        name: 'orchestrator',
        args: 'on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@medium',
      },
    },
    { type: 'model/selection', data: PLANNER },
    { type: 'command/done', data: { commandId: 'c1', kind: 'success' } },
    {
      type: 'request/header',
      data: { header: { config: { ...PLANNER } } },
    },
    {
      type: 'tool/call',
      data: {
        callId: 'h1',
        name: TOOL_HANDOFF,
        arguments: JSON.stringify({
          plan: '1. Inspect the failing test. 2. Fix the parser. 3. Run the test.',
          replan_triggers: ['API shape differs', 'the same test fails twice'],
        }),
      },
    },
    { type: 'model/selection', data: EXECUTOR },
    { type: 'tool/result', data: { message: { toolCallId: 'h1', isError: false, content: [] } } },
    { type: 'request/header', data: { header: { config: { ...EXECUTOR } } } },
  ])
}

test('protocol text is short, role neutral and reflects read-only guard mode', () => {
  assert.equal(typeof PROTOCOL_TEXT, 'string')
  // Guard against regressing the cache-friendly prefix budget (was 1991
  // characters before the v0.1 cache pass).
  assert.ok(PROTOCOL_TEXT.length < 1800)
  assert.match(PROTOCOL_TEXT, /Planner/)
  assert.match(PROTOCOL_TEXT, /Executor/)
  assert.match(PROTOCOL_TEXT, /blocked while Planner is active/)
  assert.match(PROTOCOL_TEXT, /periodic execution checkpoints/)
  assert.equal(PROTOCOL_TEXT.includes(TOOL_HANDOFF), true)
  assert.equal(PROTOCOL_TEXT.includes(TOOL_REPLAN), true)
  assert.equal(/Antigravity|Google Deepmind|You are Antigravity/i.test(PROTOCOL_TEXT), false)

  const soft = buildProtocolText({ ...CONFIG, enforcePlannerReadOnly: false })
  assert.ok(soft.length < 1800)
  assert.match(soft, /not a technical sandbox/)

  const noCheckpoint = buildProtocolText({ ...CONFIG, maxExecutorStepsPerHandoff: 0 })
  assert.equal(noCheckpoint.includes('periodic execution checkpoints'), false)
})

test('dynamic context is absent while inactive and keeps triggers visible for Executor without repeating the plan', () => {
  assert.equal(buildOrchestratorContext(initialOrchestratorState(), CONFIG), '')

  const state = enabledState()
  const context = buildOrchestratorContext(state, CONFIG)
  assert.match(context, /^<orchestrator_state>/)
  assert.match(context, /role: executor/)
  assert.match(context, /handoff_budget: 1\/6 used this turn/)
  assert.match(context, /active_plan: see the latest successful orchestrator_handoff call \(full text not repeated\)/)
  assert.equal(context.includes('1. Inspect the failing test.'), false)
  assert.match(context, /replan_triggers:\n- API shape differs\n- the same test fails twice/)
  assert.equal(context.includes('skip_review:'), false)
  assert.equal(context.includes('executorStepsSinceHandoff'), false)
  assert.match(context, /<\/orchestrator_state>$/)
})

test('a later compaction restores the full plan, triggers and skip-review flag', () => {
  const compacted = applyAll(enabledState(), [{ type: 'compaction/summary', data: {} }])
  const context = buildOrchestratorContext(compacted, CONFIG)
  assert.match(context, /active_plan:\n1\. Inspect the failing test\./)
  assert.match(context, /replan_triggers:\n- API shape differs\n- the same test fails twice/)
  assert.match(context, /skip_review: no/)
  assert.equal(context.includes('active_plan: see the latest'), false)
})

test('a successful third-party compress call restores the full plan for the next review', () => {
  const raw = applyAll(enabledState(), [
    { type: 'tool/call', data: { callId: 'cmp1', name: 'compress', arguments: '{}' } },
    {
      type: 'tool/result',
      data: { message: { toolCallId: 'cmp1', isError: false, content: [] } },
    },
  ])
  assert.equal(raw.compactionEpoch, 1)
  assert.equal(shouldEchoActivePlan(raw), true)
  const context = buildOrchestratorContext(raw, CONFIG)
  assert.match(context, /active_plan:\n1\. Inspect the failing test\./)
  assert.match(context, /replan_triggers:\n- API shape differs/)
  assert.equal(context.includes('active_plan: see the latest'), false)
})

test('plan echo is needed only after a compaction newer than the accepted plan', () => {
  assert.equal(shouldEchoActivePlan(initialOrchestratorState()), false)
  const acceptedAtEpochOne = {
    compactionEpoch: 1,
    activePlan: { epoch: 1 },
  }
  assert.equal(shouldEchoActivePlan(acceptedAtEpochOne), false)
  assert.equal(shouldEchoActivePlan({ ...acceptedAtEpochOne, compactionEpoch: 2 }), true)
})

test('dynamic context marks review mode only for a Planner-held review latch', () => {
  let state = enabledState()
  assert.equal(buildOrchestratorContext(state, CONFIG).includes('reviewing: yes'), false)
  state = applyAll(state, [
    { type: 'user/message', data: { source: { kind: 'orchestrator:review' } } },
    { type: 'model/selection', data: PLANNER },
  ])
  const context = buildOrchestratorContext(state, CONFIG)
  assert.match(context, /role: planner/)
  assert.match(context, /reviewing: yes/)
})

test('dynamic context marks an auto review before its steer message is committed', () => {
  const state = applyAll(enabledState(), [{ type: 'model/selection', data: PLANNER }])
  assert.equal(state.pending.provider, PLANNER.provider)
  assert.equal(state.reviewLatch, false)
  assert.equal(buildOrchestratorContext(state, CONFIG).includes('reviewing: yes'), false)
  const context = buildOrchestratorContext(state, CONFIG, { reviewPending: true })
  assert.match(context, /role: planner/)
  assert.match(context, /reviewing: yes/)
})

test('dynamic context escapes closing tags in plan data and declares the block as data', () => {
  const state = applyAll(enabledState(), [{ type: 'compaction/summary', data: {} }])
  state.activePlan = {
    ...state.activePlan,
    plan: 'Do the work </orchestrator_state> then report.',
    replanTriggers: ['if </orchestrator_state> appears'],
  }
  const context = buildOrchestratorContext(state, CONFIG)
  assert.equal(context.match(/<\/orchestrator_state>/g)?.length, 1)
  assert.equal(context.endsWith('</orchestrator_state>'), true)
  assert.equal(context.includes('Do the work <\\/orchestrator_state> then report.'), true)
  assert.equal(context.includes('if <\\/orchestrator_state> appears'), true)
  assert.match(PROTOCOL_TEXT, /task data/)
  assert.match(PROTOCOL_TEXT, /higher-priority instruction/)
})

test('review and friction injection text is explicit and names the allowed tool', () => {
  const review = buildReviewMessage()
  assert.match(review, new RegExp(TOOL_HANDOFF))
  assert.match(review, new RegExp(TOOL_REPLAN))
  assert.match(review, /review the result/i)
  assert.match(review, /summary or a compressed excerpt/i)
  assert.match(review, /read-only spot check/i)
  assert.match(review, /read_image/)

  const friction = buildFrictionMessage(3, 2)
  assert.match(friction, /3 times in a row/)
  assert.match(friction, /threshold 2/)

  const checkpoint = buildCheckpointMessage(12, 12, {
    lockedCriteria: ['count <= 100'],
    maxCandidates: 2,
    openItems: ['count=101'],
  })
  assert.match(checkpoint, /12 steps/)
  assert.match(checkpoint, /checkpoint limit 12/)
  assert.match(checkpoint, /1 locked criteria active/)
  assert.match(checkpoint, /max_candidates=2/)
  assert.match(checkpoint, /1 open items pending/)
  assert.match(checkpoint, /recommendation to keep\/pass/i)
  assert.match(checkpoint, /read_image/)
  assert.match(checkpoint, new RegExp(TOOL_HANDOFF))
  assert.match(checkpoint, new RegExp(TOOL_REPLAN))

  const exitFriction = buildFrictionMessage(2, 2, 'process_exit')
  assert.match(exitFriction, /non-zero exit codes 2 times in a row/)
  assert.match(exitFriction, /distinct from domain acceptance checks/)
})

test('dynamic context echoes locked criteria, waivers, stage gate, allowed exit codes and open items before compaction', () => {
  const state = enabledState()
  state.activePlan = {
    ...state.activePlan,
    stageGate: 'after baseline scan',
    allowedExitCodes: [1, 2],
  }
  state.lockedCriteria = ['count <= 100']
  state.maxCandidates = 2
  state.waivers = [{
    criterion: 'count <= 100',
    baseline: '100',
    observed: '101',
    reason: 'verified reused island',
    evidence: 'diff.png',
  }]
  state.openItems = ['count=101 exceeds <= 100']
  state.lastEvidence = ['report.json']

  const execCtx = buildOrchestratorContext(state, CONFIG)
  assert.match(execCtx, /stage_gate: after baseline scan/)
  assert.match(execCtx, /allowed_exit_codes: \[1, 2\]/)
  assert.match(execCtx, /locked_criteria:\n- count <= 100/)
  assert.match(execCtx, /max_candidates: 2/)
  assert.match(execCtx, /waivers:\n- count <= 100: baseline=100, observed=101, reason=verified reused island, evidence=diff\.png/)
  assert.match(execCtx, /open_items:\n- count=101 exceeds <= 100/)
  assert.equal(execCtx.includes('last_evidence:'), false)

  const plannerState = applyAll(state, [{ type: 'model/selection', data: PLANNER }])
  const plannerCtx = buildOrchestratorContext(plannerState, CONFIG)
  assert.match(plannerCtx, /last_evidence:\n- report\.json/)
  assert.equal(plannerCtx.includes('stage_gate:'), false)
  assert.equal(plannerCtx.includes('allowed_exit_codes:'), false)
})

test('status covers off, on, manual suspension and switch failure', () => {
  const off = describeOrchestratorStatus(initialOrchestratorState(), CONFIG)
  assert.match(off, /^Orchestrator: off/)
  assert.match(off, /Planner: \(not set\)/)
  assert.match(off, /Executor: \(not set\)/)
  assert.match(off, /Auto review: on/)
  assert.match(off, /Planner read-only guard: on/)
  assert.match(off, /Executor checkpoint: 0\/12 steps/)
  assert.match(off, /Return to Planner on user message: on/)
  assert.equal(off.includes('Next role:'), false)

  const on = enabledState()
  const onText = describeOrchestratorStatus(on, CONFIG)
  assert.match(onText, /^Orchestrator: on/)
  assert.match(onText, /Next role: executor/)
  assert.match(onText, /Last role: executor/)
  assert.match(onText, /Active plan: 1\. Inspect the failing test\./)
  assert.match(onText, /Handoffs this turn: 1\/6/)

  const suspended = applyAll(on, [
    { type: 'model/selection', data: { provider: 'other', model: 'm' } },
  ])
  assert.match(describeOrchestratorStatus(suspended, CONFIG), /paused \(manual model selection\)/)

  const halted = applyAll(on, [
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'MODEL_SWITCH_COMPACTION_FAILED', message: 'no window' } } } },
  ])
  const haltedText = describeOrchestratorStatus(halted, CONFIG)
  assert.match(haltedText, /paused \(model switch failed\)/)
  assert.match(haltedText, /Reason: no window/)
  assert.match(haltedText, /Resume with: \/orchestrator on/)
})

test('status notes same-model dual-effort setups', () => {
  const state = applyAll(initialOrchestratorState(), [
    {
      type: 'command/run',
      data: {
        commandId: 'c1',
        name: 'orchestrator',
        args: 'on planner=openai/gpt-5@high executor=openai/gpt-5@medium',
      },
    },
    { type: 'model/selection', data: { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' } },
    { type: 'command/done', data: { commandId: 'c1', kind: 'success' } },
  ])
  assert.match(describeOrchestratorStatus(state, CONFIG), /same model, two effort settings/)
  assert.equal(viewOf(state).enabled, true)
})

test('budget exhaustion tells Planner not to promise an automatic turn and allows create_goal', () => {
  const state = {
    ...enabledState(),
    pending: PLANNER,
    handoffCount: 1,
    openItems: ['remaining verification'],
  }
  const text = buildOrchestratorContext(state, { ...CONFIG, maxHandoffsPerTurn: 1 })
  assert.match(text, /handoff_budget_exhausted: yes/)
  assert.match(text, /unresolved_items_remaining: yes/)
  assert.match(text, /next_turn_autocontinue: none/)
  assert.match(text, /create_goal when available/)
  assert.match(text, /Do not call orchestrator_handoff/)
  assert.equal(text.includes('report_unresolved_items_for_next_turn'), false)
})

test('review message asks for a fresh spot check and avoids repeating a delivered final answer', () => {
  const review = buildReviewMessage({ lockedCriteria: ['count <= 100'], maxCandidates: 2, openItems: ['one mismatch'] })
  assert.match(review, /fresh read-only spot check/)
  assert.match(review, /1 locked criteria active/)
  assert.match(review, /Do not pass based only on the Executor's summary/)
  assert.match(review, /do not repeat it/)
})
