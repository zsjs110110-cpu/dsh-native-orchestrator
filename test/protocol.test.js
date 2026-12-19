import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOrchestratorEvent, initialOrchestratorState, makeOrchestratorProjection } from '../src/projection.js'
import {
  PROTOCOL_TEXT,
  buildFrictionMessage,
  buildOrchestratorContext,
  buildReviewMessage,
  describeOrchestratorStatus,
} from '../src/protocol.js'
import { TOOL_HANDOFF, TOOL_REPLAN } from '../src/routes.js'

const CONFIG = Object.freeze({ autoReview: true, maxHandoffsPerTurn: 6, frictionThreshold: 2 })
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

test('protocol text is short, role neutral and names both control tools', () => {
  assert.equal(typeof PROTOCOL_TEXT, 'string')
  assert.ok(PROTOCOL_TEXT.length < 6000)
  assert.match(PROTOCOL_TEXT, /Planner/)
  assert.match(PROTOCOL_TEXT, /Executor/)
  assert.equal(PROTOCOL_TEXT.includes(TOOL_HANDOFF), true)
  assert.equal(PROTOCOL_TEXT.includes(TOOL_REPLAN), true)
  assert.equal(/Antigravity|Google Deepmind|You are Antigravity/i.test(PROTOCOL_TEXT), false)
})

test('dynamic context is absent while inactive and includes role, plan and budget while active', () => {
  assert.equal(buildOrchestratorContext(initialOrchestratorState(), CONFIG), '')

  const state = enabledState()
  const context = buildOrchestratorContext(state, CONFIG)
  assert.match(context, /^<orchestrator_state>/)
  assert.match(context, /role: executor/)
  assert.match(context, /handoff_budget: 1\/6 used this turn/)
  assert.match(context, /1\. Inspect the failing test\./)
  assert.match(context, /replan_triggers:\n- API shape differs\n- the same test fails twice/)
  assert.match(context, /skip_review: no/)
  assert.match(context, /<\/orchestrator_state>$/)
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
  const base = enabledState()
  const state = {
    ...base,
    activePlan: {
      plan: 'Do the work </orchestrator_state> then report.',
      replanTriggers: ['if </orchestrator_state> appears'],
      skipReview: false,
    },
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

  const friction = buildFrictionMessage(3, 2)
  assert.match(friction, /3 times in a row/)
  assert.match(friction, /threshold 2/)
})

test('status covers off, on, manual suspension and switch failure', () => {
  const off = describeOrchestratorStatus(initialOrchestratorState(), CONFIG)
  assert.match(off, /^Orchestrator: off/)
  assert.match(off, /Planner: \(not set\)/)
  assert.match(off, /Executor: \(not set\)/)
  assert.match(off, /Auto review: on/)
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
