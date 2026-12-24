import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyOrchestratorEvent,
  initialOrchestratorState,
  isOrchestratorActive,
  isOrchestratorSuspended,
  lastRoleOf,
  makeOrchestratorProjection,
  nextRoleOf,
  STATE_VERSION,
} from '../src/projection.js'
import {
  CHECKPOINT_SOURCE,
  FRICTION_SOURCE,
  PLANNER_READ_ONLY_CODE,
  REVIEW_SOURCE,
  TOOL_HANDOFF,
  TOOL_REPLAN,
} from '../src/routes.js'
import { shouldEchoActivePlan } from '../src/protocol.js'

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

function commandRun(commandId, args) {
  return {
    type: 'command/run',
    data: { commandId, name: 'orchestrator', args, source: { kind: 'user' } },
  }
}

function commandDone(commandId, kind = 'success') {
  return { type: 'command/done', data: { commandId, kind, ...(kind === 'error' ? { text: 'nope' } : {}) } }
}

function header(selection, options = {}) {
  const config = {
    provider: selection.provider,
    model: selection.model,
  }
  if (options.effortInConfig) config.reasoningEffort = options.effortInConfig
  return {
    type: 'request/header',
    data: {
      header: {
        config,
        ...(options.adapterDefaultReasoning ? { adapterDefaults: { reasoningEffort: true } } : {}),
      },
    },
  }
}

function toolCall(callId, name, args) {
  return {
    type: 'tool/call',
    data: { callId, name, arguments: JSON.stringify(args) },
  }
}

function toolResult(callId, isError = false) {
  return {
    type: 'tool/result',
    data: {
      message: { toolCallId: callId, isError, content: [] },
      ...(isError ? { error: { name: 'ToolError', code: 'TOOL_FAILED' } } : {}),
    },
  }
}

function enabled(planner = PLANNER, executor = EXECUTOR) {
  return applyAll(initialOrchestratorState(), [
    commandRun('c1', `on planner=${planner.provider}/${planner.model}${planner.reasoningEffort ? `@${planner.reasoningEffort}` : ''} executor=${executor.provider}/${executor.model}${executor.reasoningEffort ? `@${executor.reasoningEffort}` : ''}`),
    { type: 'model/selection', data: planner },
    commandDone('c1'),
  ])
}

function withPlannerHeader(state, planner = PLANNER) {
  return applyAll(state, [header(planner, { effortInConfig: planner.reasoningEffort })])
}

function withHandoff(state, callId, plan = '1. Read the code. 2. Make the change. 3. Test it.', opts = {}) {
  return applyAll(state, [
    toolCall(callId, TOOL_HANDOFF, {
      plan,
      replan_triggers: ['API differs', 'same test fails twice'],
      skip_review: opts.skipReview === true,
    }),
    { type: 'model/selection', data: state.executor },
    toolResult(callId),
  ])
}

test('initial state is off, empty and safe to expose', () => {
  const state = initialOrchestratorState()
  assert.equal(state.enabled, false)
  assert.equal(state.halted, false)
  assert.equal(state.activePlan, null)
  assert.deepEqual(viewOf(state), {
    enabled: false,
    halted: false,
    suspended: false,
    planner: null,
    executor: null,
    nextRole: null,
    lastRole: null,
    planPreview: null,
    handoffCount: 0,
    maxHandoffsPerTurn: 6,
    autoReview: true,
    enforcePlannerReadOnly: true,
    executorStepsSinceHandoff: 0,
    maxExecutorStepsPerHandoff: 12,
    returnToPlannerOnUserMessage: true,
    consecutiveErrorResults: 0,
    reviewLatch: false,
    frictionLatch: false,
    haltedMessage: null,
  })
  assert.deepEqual(projection.wire.viewSchema.parse(viewOf(state)), viewOf(state))
  assert.deepEqual(projection.stateSchema.parse(state), state)
  assert.equal(STATE_VERSION, 8)
  assert.equal(state.compactionEpoch, 0)
  assert.equal(state.executorStepsSinceHandoff, 0)
  assert.equal(state.checkpointLatch, false)
  assert.deepEqual(state.lockedCriteria, [])
  assert.equal(state.maxCandidates, null)
  assert.deepEqual(state.waivers, [])
  assert.deepEqual(state.openItems, [])
  assert.deepEqual(state.lastEvidence, [])
  assert.deepEqual(state.seenFailedJobIds, [])
  assert.deepEqual(state.jobRuns, [])
  assert.deepEqual(projection.init({}, 3), initialOrchestratorState())
})

test('on command enables only when command/done succeeds, and pending role is normalized', () => {
  let state = initialOrchestratorState()
  state = applyAll(state, [
    commandRun('c1', `on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@medium`),
    { type: 'model/selection', data: PLANNER },
    commandDone('c1'),
  ])
  assert.equal(state.enabled, true)
  assert.deepEqual(state.planner, PLANNER)
  assert.deepEqual(state.executor, EXECUTOR)
  assert.deepEqual(state.pending, PLANNER)
  assert.equal(state.pendingCommand, null)
  assert.equal(nextRoleOf(state), 'planner')
  assert.equal(isOrchestratorActive(state), true)
  assert.equal(isOrchestratorSuspended(state), false)

  const view = viewOf(state)
  assert.equal(view.enabled, true)
  assert.equal(view.nextRole, 'planner')
  assert.equal(view.lastRole, null)
  assert.equal(view.planPreview, null)
})

test('command/done error and /status do not change orchestration state', () => {
  let state = enabled()
  const snapshot = { ...state }
  state = applyAll(state, [commandRun('c2', 'status'), commandDone('c2')])
  assert.deepEqual(state, snapshot)

  const before = structuredClone(state)
  state = applyAll(state, [commandRun('c3', 'on'), commandDone('c3', 'error')])
  assert.deepEqual(state, before)
})

test('off keeps routes and current selection; on with no args reuses saved routes', () => {
  let state = enabled()
  state = withPlannerHeader(state)
  state = withHandoff(state, 'h1')
  state = applyAll(state, [header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort })])
  assert.equal(state.handoffCount, 1)
  assert.equal(state.activePlan.plan.startsWith('1.'), true)

  state = applyAll(state, [commandRun('c2', 'off'), commandDone('c2')])
  assert.equal(state.enabled, false)
  assert.deepEqual(state.planner, PLANNER)
  assert.deepEqual(state.executor, EXECUTOR)
  assert.equal(state.activePlan, null)
  assert.equal(state.handoffCount, 0)
  assert.deepEqual(state.pending, null)
  assert.deepEqual(state.lastUsed, EXECUTOR)

  state = applyAll(state, [
    commandRun('c3', 'on'),
    { type: 'model/selection', data: PLANNER },
    commandDone('c3'),
  ])
  assert.equal(state.enabled, true)
  assert.deepEqual(state.planner, PLANNER)
  assert.deepEqual(state.executor, EXECUTOR)
  assert.equal(nextRoleOf(state), 'planner')
  assert.equal(state.halted, false)
  assert.equal(state.pendingCommand, null)
})

test('off clears halted and pending latches without changing selection', () => {
  let state = enabled()
  state = applyAll(state, [
    { type: 'user/message', data: { source: { kind: REVIEW_SOURCE } } },
    { type: 'user/message', data: { source: { kind: FRICTION_SOURCE } } },
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'MODEL_SWITCH_COMPACTION_FAILED', message: 'too large' } } } },
  ])
  assert.equal(state.halted, true)
  state = applyAll(state, [commandRun('c4', 'off'), commandDone('c4')])
  assert.equal(state.halted, false)
  assert.equal(state.haltedMessage, null)
  assert.equal(state.reviewLatch, false)
  assert.equal(state.frictionLatch, false)
  assert.equal(state.enabled, false)
})

test('explicit re-on with identical routes is ignored by the fold', () => {
  let state = enabled()
  state = applyAll(state, [
    commandRun('c2', `on planner=openai/gpt-5@high executor=openai/gpt-5@high`),
    commandDone('c2'),
  ])
  // The handler rejects identical routes; the fold must also never enable them.
  assert.equal(state.enabled, true)
  assert.notEqual(state.planner, null)
  assert.deepEqual(state.planner, PLANNER)

  let off = applyAll(enabled(), [commandRun('c3', 'off'), commandDone('c3')])
  const storedPlanner = off.planner
  off = applyAll(off, [
    commandRun('c4', `on planner=openai/gpt-5@high executor=openai/gpt-5@high`),
    commandDone('c4'),
  ])
  assert.equal(off.enabled, false)
  assert.deepEqual(off.planner, storedPlanner)
})

test('view reference is reused for internal-only state changes', () => {
  const state = enabled()
  const view = viewOf(state)
  const withPending = applyAll(state, [
    toolCall('h1', TOOL_HANDOFF, { plan: 'do this' }),
  ])
  assert.notEqual(withPending, state)
  assert.equal(withPending.pendingCalls.length, 1)
  assert.equal(viewOf(withPending), view)

  const withCommand = applyAll(state, [commandRun('status-1', 'status')])
  assert.equal(viewOf(withCommand), view)
})

test('successful handoff stores the active plan and moves the next role to Executor', () => {
  let state = withPlannerHeader(enabled())
  assert.equal(nextRoleOf(state), 'planner')
  assert.equal(lastRoleOf(state), 'planner')

  state = applyAll(state, [
    toolCall('h1', TOOL_HANDOFF, {
      plan: '  Do the work.  ',
      replan_triggers: [' API differs ', 'two failures'],
    }),
    { type: 'model/selection', data: EXECUTOR },
  ])
  assert.equal(nextRoleOf(state), 'executor')
  assert.equal(lastRoleOf(state), 'planner')
  assert.equal(state.activePlan, null, 'a selection alone must not publish a plan')

  state = applyAll(state, [toolResult('h1')])
  assert.deepEqual(state.activePlan, {
    plan: 'Do the work.',
    replanTriggers: ['API differs', 'two failures'],
    skipReview: false,
    stageGate: null,
    allowedExitCodes: [],
    epoch: 0,
  })
  assert.equal(state.handoffCount, 1)
  assert.equal(state.consecutiveErrorResults, 0)
  assert.equal(state.reviewLatch, false)
  assert.equal(state.frictionLatch, false)
  assert.equal(state.pendingCalls.length, 0)
  assert.equal(nextRoleOf(state), 'executor')

  state = applyAll(state, [header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort })])
  assert.equal(lastRoleOf(state), 'executor')
  assert.equal(state.pending, null)
  const view = viewOf(state)
  assert.equal(view.planPreview, 'Do the work.')
  assert.equal(view.handoffCount, 1)
})

test('failed orchestrator tool results do not publish a plan or count as execution failures', () => {
  let state = withPlannerHeader(enabled())
  state = applyAll(state, [
    toolCall('h1', TOOL_HANDOFF, { plan: '' }),
    toolResult('h1', true),
  ])
  assert.equal(state.activePlan, null)
  assert.equal(state.handoffCount, 0)
  assert.equal(state.consecutiveErrorResults, 0)
  assert.equal(state.pendingCalls.length, 0)

  const invalidReplan = applyAll(state, [
    toolCall('r0', TOOL_REPLAN, { reason: '', summary: '' }),
    toolResult('r0', true),
  ])
  assert.equal(invalidReplan.consecutiveErrorResults, 0)
  assert.equal(invalidReplan.pendingCalls.length, 0)

  const normalFailure = applyAll(state, [
    toolCall('e1', 'read_file', {}),
    toolResult('e1', true),
  ])
  assert.equal(normalFailure.consecutiveErrorResults, 1)

  const validCall = applyAll(state, [toolCall('h2', TOOL_HANDOFF, { plan: 'do it' })])
  assert.equal(validCall.pendingCalls.length, 1)
  const withPlan = applyAll(validCall, [toolResult('h2')])
  assert.equal(withPlan.activePlan.plan, 'do it')
  assert.equal(withPlan.handoffCount, 1)
  assert.equal(withPlan.consecutiveErrorResults, 0)
})

test('tool call for control tools needs no durable record for replan', () => {
  let state = withPlannerHeader(enabled())
  state = applyAll(state, [
    toolCall('h1', TOOL_HANDOFF, { plan: 'do it' }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h1'),
    header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort }),
  ])
  state = applyAll(state, [
    toolCall('r1', TOOL_REPLAN, { reason: 'blocked', summary: 'nothing done' }),
    { type: 'model/selection', data: PLANNER },
    toolResult('r1'),
  ])
  assert.equal(state.activePlan.plan, 'do it')
  assert.equal(state.handoffCount, 1)
  assert.equal(nextRoleOf(state), 'planner')
  assert.equal(state.pendingCalls.length, 0)
})

test('successful handoff clears both latches and resets the error streak', () => {
  let state = withPlannerHeader(enabled())
  state = withHandoff(state, 'h1')
  state = applyAll(state, [
    { type: 'user/message', data: { source: { kind: REVIEW_SOURCE } } },
    { type: 'user/message', data: { source: { kind: FRICTION_SOURCE } } },
    toolResult('err1', true),
  ])
  assert.equal(state.reviewLatch, true)
  assert.equal(state.frictionLatch, true)
  assert.equal(state.consecutiveErrorResults, 1)

  state = applyAll(state, [
    toolCall('h2', TOOL_HANDOFF, { plan: 'revised plan' }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h2'),
  ])
  assert.equal(state.activePlan.plan, 'revised plan')
  assert.equal(state.handoffCount, 2)
  assert.equal(state.reviewLatch, false)
  assert.equal(state.frictionLatch, false)
  assert.equal(state.consecutiveErrorResults, 0)
})

test('turn/start resets per-turn plan, budget, error streak and latches only', () => {
  let state = withPlannerHeader(enabled())
  state = withHandoff(state, 'h1')
  state = applyAll(state, [
    { type: 'user/message', data: { source: { kind: REVIEW_SOURCE } } },
    { type: 'user/message', data: { source: { kind: FRICTION_SOURCE } } },
    toolResult('err1', true),
    toolCall('h2', TOOL_HANDOFF, { plan: 'not settled' }),
  ])
  state = applyAll(state, [header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort })])
  state = applyAll(state, [{ type: 'turn/start', data: { turn: 2 } }])
  assert.equal(state.enabled, true)
  assert.deepEqual(state.planner, PLANNER)
  assert.deepEqual(state.executor, EXECUTOR)
  assert.equal(state.activePlan, null)
  assert.equal(state.handoffCount, 0)
  assert.equal(state.consecutiveErrorResults, 0)
  assert.equal(state.reviewLatch, false)
  assert.equal(state.frictionLatch, false)
  assert.equal(state.pendingCalls.length, 0)
  assert.deepEqual(state.lastUsed, EXECUTOR)
})

test('a user message outside the two routes suspends orchestration without clearing it', () => {
  let state = enabled()
  state = applyAll(state, [
    { type: 'model/selection', data: { provider: 'other', model: 'model-x' } },
  ])
  let view = viewOf(state)
  assert.equal(state.enabled, true)
  assert.equal(view.enabled, true)
  assert.equal(view.suspended, true)
  assert.equal(view.nextRole, null)
  assert.equal(isOrchestratorActive(state), false)
  assert.equal(isOrchestratorSuspended(state), true)

  state = applyAll(state, [{ type: 'model/selection', data: PLANNER }])
  view = viewOf(state)
  assert.equal(view.suspended, false)
  assert.equal(view.nextRole, 'planner')
  assert.equal(isOrchestratorActive(state), true)
})

test('MODEL_SWITCH_COMPACTION_FAILED halts orchestration and preserves the pending plan for recovery', () => {
  let state = enabled()
  state = applyAll(state, [header(PLANNER, { effortInConfig: PLANNER.reasoningEffort })])
  state = applyAll(state, [
    toolCall('h1', TOOL_HANDOFF, { plan: 'do it' }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h1'),
    {
      type: 'turn/end',
      data: {
        reason: {
          kind: 'error',
          error: { code: 'MODEL_SWITCH_COMPACTION_FAILED', message: 'no safe compression window' },
        },
      },
    },
  ])
  assert.equal(state.halted, true)
  assert.equal(state.haltedMessage, 'no safe compression window')
  assert.deepEqual(state.pending, EXECUTOR)
  assert.deepEqual(state.lastUsed, PLANNER)
  assert.equal(viewOf(state).halted, true)
  assert.equal(viewOf(state).suspended, false)

  // A new user turn must not clear the halted gate.
  state = applyAll(state, [{ type: 'turn/start', data: { turn: 2 } }])
  assert.equal(state.halted, true)
  assert.equal(state.activePlan, null)
  // The live listener resets the pending route to the failed-from model.
  state = applyAll(state, [{ type: 'model/selection', data: PLANNER }])
  assert.deepEqual(state.pending, PLANNER)
  assert.equal(viewOf(state).halted, true)

  state = applyAll(state, [commandRun('c9', 'on'), commandDone('c9')])
  assert.equal(state.halted, false)
  assert.equal(state.haltedMessage, null)
  assert.equal(state.enabled, true)
})

test('a non-compaction turn error clears pending calls but does not halt', () => {
  let state = withPlannerHeader(enabled())
  state = applyAll(state, [
    toolCall('h1', TOOL_HANDOFF, { plan: 'do it' }),
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'NETWORK' } } } },
  ])
  assert.equal(state.pendingCalls.length, 0)
  assert.equal(state.halted, false)
})

test('request/header handles adapter-default effort and clears pending only when the route matches', () => {
  let state = enabled({ provider: 'openai', model: 'gpt-5' }, EXECUTOR)
  assert.equal(state.enabled, true)
  state = applyAll(state, [
    header({ provider: 'openai', model: 'gpt-5' }, {
      effortInConfig: 'medium',
      adapterDefaultReasoning: true,
    }),
  ])
  assert.deepEqual(state.lastUsed, { provider: 'openai', model: 'gpt-5' })
  assert.equal(state.pending, null)
  assert.equal(nextRoleOf(state), 'planner')

  let explicit = enabled(PLANNER, EXECUTOR)
  explicit = applyAll(explicit, [
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
  ])
  assert.deepEqual(explicit.lastUsed, PLANNER)
  assert.equal(explicit.pending, null)
  assert.equal(nextRoleOf(explicit), 'planner')
})

test('unrelated tool calls and non-orchestrator events return the same state', () => {
  const state = withPlannerHeader(enabled())
  assert.equal(applyOrchestratorEvent(state, {
    type: 'tool/call',
    data: { callId: 'x', name: 'read_file', arguments: '{}' },
  }), state)
  assert.equal(applyOrchestratorEvent(state, { type: 'user/message', data: { source: { kind: 'user' } } }), state)
})

test('compaction summary and prune advance the epoch without losing the active plan', () => {
  const state = withHandoff(withPlannerHeader(enabled()), 'h1')
  const summarized = applyOrchestratorEvent(state, { type: 'compaction/summary', data: {} })
  assert.notEqual(summarized, state)
  assert.equal(summarized.compactionEpoch, 1)
  assert.equal(summarized.activePlan.epoch, 0)
  assert.equal(summarized.activePlan, state.activePlan)
  assert.equal(summarized.handoffCount, 1)
  assert.equal(nextRoleOf(summarized), 'executor')

  const pruned = applyOrchestratorEvent(summarized, { type: 'compaction/prune', data: {} })
  assert.equal(pruned.compactionEpoch, 2)
  assert.equal(pruned.activePlan, state.activePlan)
  assert.equal(pruned.handoffCount, 1)

  let replayed = initialOrchestratorState()
  for (const event of [
    commandRun('c1', `on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@medium`),
    { type: 'model/selection', data: PLANNER },
    commandDone('c1'),
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h1', TOOL_HANDOFF, { plan: '1. Read the code. 2. Make the change. 3. Test it.', replan_triggers: ['API differs', 'same test fails twice'] }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h1'),
    { type: 'compaction/summary', data: {} },
    { type: 'compaction/prune', data: {} },
  ]) replayed = applyOrchestratorEvent(replayed, event)
  assert.deepEqual(replayed, pruned)
})

test('an invalid handoff call is tracked until its failed result without publishing a plan', () => {
  const state = withPlannerHeader(enabled())
  const pending = applyOrchestratorEvent(state, {
    type: 'tool/call',
    data: { callId: 'x', name: TOOL_HANDOFF, arguments: '{"plan":""}' },
  })
  assert.notEqual(pending, state)
  assert.deepEqual(pending.pendingCalls, [{ callId: 'x', name: TOOL_HANDOFF }])
  const done = applyOrchestratorEvent(pending, toolResult('x', true))
  assert.equal(done.pendingCalls.length, 0)
  assert.equal(done.activePlan, null)
  assert.equal(done.handoffCount, 0)
  assert.equal(done.consecutiveErrorResults, 0)
})

test('a successful third-party compress call advances the plan-replay epoch', () => {
  let state = withPlannerHeader(enabled())
  state = withHandoff(state, 'h1')
  assert.equal(shouldEchoActivePlan(state), false)

  const call = toolCall('compress-1', 'compress', { content: 'summary' })
  state = applyOrchestratorEvent(state, call)
  assert.deepEqual(state.pendingCalls, [{ callId: 'compress-1', name: 'compress' }])
  state = applyOrchestratorEvent(state, toolResult('compress-1'))
  assert.equal(state.compactionEpoch, 1)
  assert.equal(state.pendingCalls.length, 0)
  assert.equal(shouldEchoActivePlan(state), true)

  // A failed compress call did not fold any history and must not spend the
  // plan-replay epoch.
  state = applyOrchestratorEvent(state, toolCall('compress-2', 'compress', { content: 'summary' }))
  state = applyOrchestratorEvent(state, toolResult('compress-2', true))
  assert.equal(state.compactionEpoch, 1)
  assert.equal(state.pendingCalls.length, 0)
})

test('incremental folding, full replay, fork-prefix replay and noisy replay agree', () => {
  const prefix = [
    commandRun('c1', 'on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@medium'),
    { type: 'model/selection', data: PLANNER },
    commandDone('c1'),
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h1', TOOL_HANDOFF, { plan: '1. Implement. 2. Verify.', replan_triggers: ['API differs'] }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h1'),
    header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort }),
  ]
  const suffix = [
    toolCall('e1', 'bash', {}),
    toolResult('e1', true),
    { type: 'user/message', data: { source: { kind: REVIEW_SOURCE } } },
    { type: 'model/selection', data: PLANNER },
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h2', TOOL_HANDOFF, { plan: '1. Revise. 2. Verify again.' }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h2'),
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
  ]
  const events = [...prefix, ...suffix]

  let incremental = initialOrchestratorState()
  for (const event of events) incremental = applyOrchestratorEvent(incremental, event)
  const oneShot = applyAll(initialOrchestratorState(), events)
  assert.deepEqual(incremental, oneShot)
  assert.deepEqual(viewOf(incremental), viewOf(oneShot))

  const forked = applyAll(projection.init({ id: 'fork' }, prefix.length), events)
  assert.deepEqual(forked, oneShot)
  assert.deepEqual(viewOf(forked), viewOf(oneShot))

  const replayedPrefix = applyAll(initialOrchestratorState(), prefix)
  const noisy = applyAll(replayedPrefix, [
    ...suffix,
    { type: 'notice', data: {} },
  ])
  assert.deepEqual(noisy, oneShot)
})

test('executorStepsSinceHandoff counts tool-bearing Executor steps, not request headers', () => {
  let state = withPlannerHeader(enabled())
  assert.equal(state.executorStepsSinceHandoff, 0)

  state = withHandoff(state, 'h1')
  // A header is emitted when a request starts, not once per tool step:
  // the real DSH loop reuses a header while executing several consecutive
  // tool steps. Repeated headers alone must not advance the checkpoint.
  state = applyAll(state, [
    header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort }),
    header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort }),
  ])
  assert.equal(state.executorStepsSinceHandoff, 0)

  state = applyAll(state, [
    { type: 'step/start', data: { turn: 1, step: 1 } },
    toolResult('step-1'),
    { type: 'step/end', data: { turn: 1, step: 1 } },
  ])
  assert.equal(state.executorStepsSinceHandoff, 1)
  assert.equal(state.executorStepHadToolResult, false)

  // A step with no tool result does not count.
  state = applyAll(state, [
    { type: 'step/start', data: { turn: 1, step: 2 } },
    { type: 'step/end', data: { turn: 1, step: 2 } },
  ])
  assert.equal(state.executorStepsSinceHandoff, 1)

  state = applyAll(state, [
    { type: 'step/start', data: { turn: 1, step: 3 } },
    toolResult('step-3'),
    { type: 'step/end', data: { turn: 1, step: 3 } },
  ])
  assert.equal(state.executorStepsSinceHandoff, 2)

  state = applyAll(state, [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_SOURCE } } },
    { type: 'model/selection', data: PLANNER },
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
  ])
  assert.equal(state.checkpointLatch, true)
  assert.equal(state.executorStepsSinceHandoff, 0)

  // Read-only denial errors do not advance the execution failure streak.
  state = applyAll(state, [
    {
      type: 'tool/result',
      data: {
        message: { toolCallId: 'guard-1', isError: true, content: [] },
        error: { name: 'OrchestratorPlannerReadOnlyError', code: PLANNER_READ_ONLY_CODE, reason: 'blocked' },
      },
    },
  ])
  assert.equal(state.consecutiveErrorResults, 0)

  state = withHandoff(state, 'h2', '2. Revised plan.')
  assert.equal(state.checkpointLatch, false)
  assert.equal(state.executorStepsSinceHandoff, 0)
})

test('locked criteria, waivers, open items and exit-code deduplication replay consistently', () => {
  const events = [
    commandRun('c1', 'on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@medium'),
    { type: 'model/selection', data: PLANNER },
    commandDone('c1'),
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h1', TOOL_HANDOFF, {
      plan: '1. Save baseline diagnostics. 2. Test up to 2 candidates.',
      acceptance_criteria: ['count <= 100', 'save diagnostics before editing'],
      max_candidates: 2,
      stage_gate: 'after baseline scan',
      allowed_exit_codes: [2],
    }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h1'),
    header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort }),
    // Expected non-zero exit code 2 (allowed) stays OK.
    {
      type: 'tool/result',
      data: { message: { toolCallId: 'cmd-allowed', isError: false, content: [] }, exitCode: 2, jobId: 'j-ok' },
    },
    // Domain result exitCode 0 with count=101 is not a tool/process failure.
    {
      type: 'tool/result',
      data: { message: { toolCallId: 'cmd-metric', isError: false, content: [] }, exitCode: 0, jobId: 'j-metric' },
    },
    // Unexpected exitCode 1 with isError=false, reported twice for the same jobId -> counted once.
    {
      type: 'tool/result',
      data: { message: { toolCallId: 'cmd-fail-1a', isError: false, content: [] }, exitCode: 1, jobId: 'j-1' },
    },
    {
      type: 'tool/result',
      data: { message: { toolCallId: 'cmd-fail-1b', isError: false, content: [] }, exitCode: 1, jobId: 'j-1' },
    },
    toolCall('r1', TOOL_REPLAN, {
      kind: 'stage_complete',
      reason: 'scan finished',
      summary: 'count=101, recommend keep',
      evidence: ['report.json'],
      open_items: ['count=101 exceeds <= 100'],
    }),
    { type: 'model/selection', data: PLANNER },
    toolResult('r1'),
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h2', TOOL_HANDOFF, {
      plan: '1. Proceed with documented exception.',
      waivers: [{
        criterion: 'count <= 100',
        baseline: '100',
        observed: '101',
        reason: 'verified reused island',
        evidence: 'diff.png',
      }],
    }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h2'),
    // Turn 2 starts while openItems is still unresolved -> locked state carries over.
    { type: 'turn/start', data: { turn: 2 } },
  ]

  let state = initialOrchestratorState()
  for (const event of events) {
    state = applyOrchestratorEvent(state, event)
  }
  const replayed = events.reduce((current, event) => applyOrchestratorEvent(current, event), initialOrchestratorState())
  assert.deepEqual(state, replayed)
  assert.deepEqual(state.lockedCriteria, ['count <= 100', 'save diagnostics before editing'])
  assert.equal(state.maxCandidates, 2)
  assert.equal(state.waivers.length, 1)
  assert.deepEqual(state.openItems, ['count=101 exceeds <= 100'])
  assert.deepEqual(state.lastEvidence, ['report.json'])

  // Once Planner resolves open items and completes a clean turn, the next turn starts fresh.
  state = applyAll(state, [
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h3', TOOL_HANDOFF, { plan: 'Wrap up.', clear_open_items: true }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h3'),
    { type: 'turn/start', data: { turn: 3 } },
  ])
  assert.deepEqual(state.openItems, [])
  assert.deepEqual(state.lockedCriteria, [])
  assert.equal(state.maxCandidates, null)
  assert.deepEqual(state.waivers, [])
})

test('DSH job lifecycle events supply exit codes for durable classification and reset at turn start', () => {
  const log = []
  let state = initialOrchestratorState()
  const push = (...events) => {
    for (const event of events) {
      log.push(event)
      state = applyOrchestratorEvent(state, event)
    }
  }
  push(
    commandRun('c1', 'on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@medium'),
    { type: 'model/selection', data: PLANNER },
    commandDone('c1'),
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h1', TOOL_HANDOFF, { plan: 'Run inspection commands.', allowed_exit_codes: [2] }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h1'),
    header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort }),
  )
  const job = (callId, jobId, exitCode) => [
    {
      type: 'job/registered',
      data: { jobId, kind: 'pwsh', toolCall: { callId, rootCallId: callId } },
    },
    {
      type: 'job/settled',
      data: {
        jobId,
        kind: 'pwsh',
        toolCall: { callId, rootCallId: callId },
        status: 'completed',
        detail: `exit code: ${exitCode}`,
      },
    },
    { type: 'tool/result', data: { message: { toolCallId: callId, isError: false, content: [] } } },
  ]

  push(...job('call-allow', 'job-allow', 2))
  assert.equal(state.consecutiveErrorResults, 0)
  push(...job('call-fail-1', 'job-1', 1))
  assert.equal(state.consecutiveErrorResults, 1)
  assert.deepEqual(state.seenFailedJobIds, ['job-1'])
  push(...job('call-fail-2', 'job-2', 1))
  assert.equal(state.consecutiveErrorResults, 2)
  assert.equal(state.jobRuns.length, 3)
  assert.equal(state.jobRuns.find(run => run.jobId === 'job-allow').exitCode, 2)
  assert.equal(state.jobRuns.find(run => run.jobId === 'job-1').exitCode, 1)

  const replayed = log.reduce((current, event) => applyOrchestratorEvent(current, event), initialOrchestratorState())
  assert.deepEqual(replayed, state)

  push({ type: 'turn/start', data: { turn: 2 } })
  assert.deepEqual(state.jobRuns, [])
  assert.deepEqual(state.seenFailedJobIds, [])
  assert.equal(state.consecutiveErrorResults, 0)
})

test('turn/start keeps locked constraints after an unreviewed budget-exhausted turn', () => {
  const config = { ...CONFIG, maxHandoffsPerTurn: 1 }
  const apply = (current, events) => events.reduce(
    (state, event) => applyOrchestratorEvent(state, event, config),
    current,
  )
  let state = enabled()
  state = apply(state, [
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
    toolCall('h1', TOOL_HANDOFF, {
      plan: 'Measure then finish.',
      acceptance_criteria: ['count <= 100'],
      max_candidates: 2,
      waivers: [{
        criterion: 'old-condition',
        baseline: 'old baseline',
        observed: 'new observation',
        reason: 'explicitly recorded',
      }],
      allowed_exit_codes: [2],
    }),
    { type: 'model/selection', data: EXECUTOR },
    toolResult('h1'),
    header(EXECUTOR, { effortInConfig: EXECUTOR.reasoningEffort }),
    toolCall('r1', TOOL_REPLAN, {
      reason: 'stage report',
      summary: 'work remains',
      evidence: ['report.json'],
    }),
    { type: 'model/selection', data: PLANNER },
    toolResult('r1'),
    header(PLANNER, { effortInConfig: PLANNER.reasoningEffort }),
  ])
  assert.equal(state.handoffCount, 1)
  assert.equal(state.reviewLatch, false)
  assert.deepEqual(state.openItems, [])
  assert.equal(state.activePlan != null, true)

  state = apply(state, [{ type: 'turn/start', data: { turn: 2 } }])
  assert.equal(state.activePlan, null)
  assert.equal(state.handoffCount, 0)
  assert.deepEqual(state.lockedCriteria, ['count <= 100'])
  assert.equal(state.maxCandidates, 2)
  assert.equal(state.waivers.length, 1)
  assert.deepEqual(state.lastEvidence, ['report.json'])
  assert.deepEqual(state.openItems, [])
  assert.deepEqual(state.jobRuns, [])
})
