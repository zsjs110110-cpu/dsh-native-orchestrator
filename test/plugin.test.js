import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness } from './fake-dsh.js'
import {
  CHECKPOINT_SOURCE,
  FRICTION_SOURCE,
  PLANNER_READ_ONLY_CODE,
  REVIEW_SOURCE,
  TOOL_HANDOFF,
  TOOL_REPLAN,
} from '../src/routes.js'
import { normalizeConfig } from '../src/config.js'

const PLANNER = { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' }
const EXECUTOR = { provider: 'anthropic', model: 'claude-sonnet', reasoningEffort: 'medium' }
const ON = '/orchestrator on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@medium'

async function boot(config) {
  const h = createHarness()
  await h.install(config)
  const root = h.createAgent({ id: 'root' })
  return { h, root }
}

async function enable(h, root) {
  const { result } = await h.sendCommand(root, ON)
  assert.equal(result.kind, 'success', result.text)
  return result
}

function contextOf(agent) {
  return agent._internal.contexts[0].text()
}

test('install adds prompt contributions to top-level agents only and unwinds cleanly', async () => {
  const h = createHarness()
  const preexisting = h.createAgent({ id: 'preexisting' })
  await h.install()
  const root = h.createAgent({ id: 'root' })
  const child = h.createAgent({ id: 'child', origin: 'subagent' })

  for (const agent of [preexisting, root]) {
    assert.equal(agent._internal.sections.length, 1)
    assert.equal(agent._internal.sections[0].name, 'orchestrator:protocol')
    assert.equal(agent._internal.sections[0].order, 610)
    assert.equal(agent._internal.contexts.length, 1)
    assert.equal(agent._internal.contexts[0].name, 'orchestrator:state')
    assert.equal(agent._internal.contexts[0].order, 221)
    assert.deepEqual(h.toolNames(agent), [])
  }
  assert.equal(child._internal.sections.length, 0)
  assert.equal(child._internal.contexts.length, 0)
  assert.deepEqual(h.toolNames(child), [])
  assert.equal(h.commands.has('orchestrator'), true)

  // 关闭状态下不注入协议文本，启用后才注入。
  assert.equal(root._internal.sections[0].text(), '')
  await enable(h, root)
  assert.match(root._internal.sections[0].text(), /Planner/)
  assert.match(root._internal.contexts[0].text(), /role: planner/)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())

  const refused = await h.sendCommand(child, ON)
  assert.equal(refused.result.kind, 'error')
  assert.match(refused.result.text, /top-level/)
  assert.deepEqual(h.toolNames(child), [])

  h.unload()
  assert.equal(h.commands.has('orchestrator'), false)
  assert.equal(root._internal.sections.length, 0)
  assert.equal(root._internal.contexts.length, 0)
  assert.deepEqual(h.toolNames(root), [])
  assert.equal(preexisting._internal.sections.length, 0)
  const late = h.createAgent({ id: 'late' })
  assert.equal(late._internal.sections.length, 0)
  assert.deepEqual(h.warnings(), [])
})

test('enable validates routes, selects Planner, and tool visibility follows the active state', async () => {
  const { h, root } = await boot()

  let { result } = await h.sendCommand(root, '/orchestrator status')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Orchestrator: off/)

  result = (await h.sendCommand(root, '/orchestrator on')).result
  assert.equal(result.kind, 'error')
  assert.match(result.text, /No routes have been saved/)
  assert.equal(h.state(root).enabled, false)

  result = (await h.sendCommand(
    root,
    '/orchestrator on planner=openai/gpt-5@high executor=openai/gpt-5@high',
  )).result
  assert.equal(result.kind, 'error')
  assert.match(result.text, /must differ/)

  result = (await h.sendCommand(
    root,
    '/orchestrator on planner=openai/gpt-5@high executor=anthropic/claude-sonnet@huge',
  )).result
  assert.equal(result.kind, 'error')
  assert.match(result.text, /unknown reasoning effort/i)
  assert.equal(h.state(root).enabled, false)

  result = (await h.sendCommand(
    root,
    '/orchestrator on planner=nowindow/model executor=anthropic/claude-sonnet@medium',
  )).result
  assert.equal(result.kind, 'error')
  assert.match(result.text, /contextWindow/)

  result = (await h.sendCommand(root, ON)).result
  assert.equal(result.kind, 'success', result.text)
  let state = h.state(root)
  assert.equal(state.enabled, true)
  assert.deepEqual(state.planner, PLANNER)
  assert.deepEqual(state.executor, EXECUTOR)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())

  // 用户手选一个完全不同的模型：暂停而不清空 routes。
  root.model.select({ provider: 'other', model: 'model-x', reasoningEffort: 'low' })
  state = h.state(root)
  assert.equal(state.enabled, true)
  assert.equal(state.halted, false)
  assert.equal(state.pending.model, 'model-x')
  assert.deepEqual(h.toolNames(root), [])
  const paused = (await h.sendCommand(root, '/orchestrator status')).result
  assert.equal(paused.kind, 'success')
  assert.match(paused.text, /paused/i)

  // 手选回 Planner：恢复活动状态，无需重新执行 /on。
  root.model.select(PLANNER)
  assert.equal(h.state(root).pending.model, 'gpt-5')
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())

  result = (await h.sendCommand(root, '/orchestrator off')).result
  assert.equal(result.kind, 'success')
  state = h.state(root)
  assert.equal(state.enabled, false)
  assert.equal(state.lastUsed, null)
  assert.deepEqual(state.planner, PLANNER)
  assert.deepEqual(state.executor, EXECUTOR)
  assert.deepEqual(h.toolNames(root), [])

  result = (await h.sendCommand(root, '/orchestrator on')).result
  assert.equal(result.kind, 'success', result.text)
  state = h.state(root)
  assert.equal(state.enabled, true)
  assert.deepEqual(state.planner, PLANNER)
  assert.deepEqual(state.executor, EXECUTOR)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())
  assert.deepEqual(h.warnings(), [])
})

test('handoff and replan are guarded by role and handoff result records the plan', async () => {
  const { h, root } = await boot()
  await enable(h, root)

  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_REPLAN, { reason: 'bad assumption', summary: 'nothing done' })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /can only be called by Executor/)
  assert.equal(h.state(root).activePlan, null)

  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '1. Change the parser. 2. Run the parser tests.',
    replan_triggers: ['A parser test fails twice'],
    skip_review: false,
  })
  assert.equal(run.ok, true, run.error?.message)
  let state = h.state(root)
  assert.equal(state.handoffCount, 1)
  assert.equal(state.activePlan.plan, '1. Change the parser. 2. Run the parser tests.')
  assert.deepEqual(state.activePlan.replanTriggers, ['A parser test fails twice'])
  assert.equal(state.activePlan.skipReview, false)
  assert.deepEqual(state.pending, EXECUTOR)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())

  run = await h.runTool(root, TOOL_HANDOFF, { plan: 'executor must not hand off' })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /can only be called by Planner/)
  assert.equal(h.state(root).handoffCount, 1)

  h.requestHeader(root)
  assert.deepEqual(h.state(root).lastUsed, EXECUTOR)
  run = await h.runTool(root, TOOL_REPLAN, { reason: 'API differs', summary: 'Read the code; no edits yet.' })
  assert.equal(run.ok, true, run.error?.message)
  state = h.state(root)
  assert.deepEqual(state.pending, PLANNER)
  assert.equal(state.activePlan.plan, '1. Change the parser. 2. Run the parser tests.')
  assert.equal(state.handoffCount, 1)
  assert.deepEqual(state.lastUsed, EXECUTOR)

  h.requestHeader(root)
  run = await h.runTool(root, TOOL_REPLAN, { reason: 'again', summary: 'planner must not replan' })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /can only be called by Executor/)
  assert.equal(h.state(root).activePlan.plan, '1. Change the parser. 2. Run the parser tests.')
  assert.deepEqual(h.warnings(), [])
})

test('runtime context references the handoff call while keeping triggers visible for Executor until compaction', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)

  const run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '1. SECRET-PLAN-PAYLOAD. 2. Verify the parser output.',
    replan_triggers: ['SECRET-TRIGGER: parser output differs'],
  })
  assert.equal(run.ok, true, run.error?.message)
  let context = contextOf(root)
  assert.match(context, /active_plan: see the latest successful orchestrator_handoff call \(full text not repeated\)/)
  assert.equal(context.includes('SECRET-PLAN-PAYLOAD'), false)
  assert.match(context, /replan_triggers:\n- SECRET-TRIGGER: parser output differs/)
  assert.equal(context.includes('skip_review:'), false)

  h.append(root, 'compaction/summary', {})
  context = contextOf(root)
  assert.match(context, /active_plan:\n1\. SECRET-PLAN-PAYLOAD\./)
  assert.match(context, /replan_triggers:\n- SECRET-TRIGGER: parser output differs/)
  assert.match(context, /skip_review: no/)
  assert.equal(h.state(root).compactionEpoch, 1)
  assert.equal(h.state(root).activePlan.epoch, 0)
  assert.deepEqual(h.warnings(), [])
})

test('automatic review steers one latched Planner turn after each executor handoff', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)

  let run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '1. Build feature A. 2. Run tests.',
    replan_triggers: [],
  })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  assert.deepEqual(h.state(root).lastUsed, EXECUTOR)

  h.turnStopping(root)
  let state = h.state(root)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(state.lastUsed, EXECUTOR)
  assert.equal(state.reviewLatch, false)
  assert.equal(root.steered.length, 1)
  const firstReview = root.steered[0]
  assert.equal(firstReview.source.kind, REVIEW_SOURCE)
  assert.match(firstReview.content[0].text, /review/i)

  // 同一批 turn-stopping 事件重复触发不会重复 steer。
  h.turnStopping(root)
  assert.equal(root.steered.length, 1)

  // 消息被接受到日志后 latch 才落定。
  h.append(root, 'user/message', firstReview)
  assert.equal(h.state(root).reviewLatch, true)
  h.requestHeader(root)
  assert.deepEqual(h.state(root).lastUsed, PLANNER)
  h.turnStopping(root)
  assert.equal(root.steered.length, 1)

  // Planner 新一轮 handoff 成功后，复核 latch 必须重新布防。
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '1. Build feature A with the review fixes. 2. Run tests.',
    replan_triggers: [],
  })
  assert.equal(run.ok, true, run.error?.message)
  state = h.state(root)
  assert.equal(state.handoffCount, 2)
  assert.equal(state.reviewLatch, false)
  h.requestHeader(root)
  h.turnStopping(root)
  assert.equal(root.steered.length, 2)
  assert.equal(h.state(root).pending.model, 'gpt-5')

  // 标记为 skip_review 的 handoff 不再自动复核，但仍把下一步停在 Planner。
  h.append(root, 'user/message', root.steered[1])
  h.requestHeader(root)
  // 已有两次交接；换到新回合后 handoffCount 归零，skip_review 才是契约允许的。
  h.startTurn(root)
  h.requestHeader(root)
  h.claimUserMessage(root)
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '1. Rename a private helper. 2. Run lint.',
    replan_triggers: [],
    skip_review: true,
  })
  assert.equal(run.ok, true, run.error?.message)
  assert.equal(h.state(root).activePlan.skipReview, true)
  h.requestHeader(root)
  h.turnStopping(root)
  assert.equal(root.steered.length, 2)
  state = h.state(root)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(state.lastUsed, EXECUTOR)
  assert.deepEqual(h.warnings(), [])
})

test('automatic review is marked reviewing before its steer message is committed', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  const run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Implement. 2. Verify.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  h.turnStopping(root)
  assert.equal(root.steered.length, 1)
  assert.equal(h.state(root).reviewLatch, false)
  assert.match(contextOf(root), /role: planner/)
  assert.match(contextOf(root), /reviewing: yes/)

  h.append(root, 'user/message', root.steered[0])
  assert.equal(h.state(root).reviewLatch, true)
  assert.match(contextOf(root), /reviewing: yes/)

  h.startTurn(root)
  assert.equal(contextOf(root).includes('reviewing: yes'), false)
})

test('repeated Executor tool errors return to Planner once and rearm after a new handoff', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Read. 2. Patch. 3. Test.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  assert.deepEqual(h.state(root).lastUsed, EXECUTOR)

  h.failTool(root, 'read_file')
  let state = h.state(root)
  assert.equal(state.pending, null)
  assert.equal(state.consecutiveErrorResults, 1)
  assert.equal(root.injected.length, 0)

  h.failTool(root, 'bash')
  state = h.state(root)
  assert.deepEqual(state.pending, PLANNER)
  assert.equal(state.frictionLatch, false)
  assert.equal(root.injected.length, 1)
  const firstFriction = root.injected[0]
  assert.equal(firstFriction.source.kind, FRICTION_SOURCE)
  assert.match(firstFriction.content[0].text, /Planner/)

  // 并行工具批次的后续失败不得重复触发注入。
  h.failTool(root, 'read_file')
  assert.equal(root.injected.length, 1)
  assert.equal(root.selections.filter(selection => selection.model === 'gpt-5').length > 0, true)

  h.append(root, 'user/message', firstFriction)
  state = h.state(root)
  assert.equal(state.frictionLatch, true)
  assert.deepEqual(state.pending, PLANNER)
  h.requestHeader(root)
  assert.deepEqual(h.state(root).lastUsed, PLANNER)

  // 新的 handoff 成功后才解除摩擦 latch。
  run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Retry with a different approach. 2. Test.' })
  assert.equal(run.ok, true, run.error?.message)
  state = h.state(root)
  assert.equal(state.frictionLatch, false)
  assert.equal(state.consecutiveErrorResults, 0)
  h.requestHeader(root)

  h.failTool(root, 'read_file')
  assert.equal(root.injected.length, 1)
  h.failTool(root, 'bash')
  assert.equal(root.injected.length, 2)
  assert.equal(root.injected[1].source.kind, FRICTION_SOURCE)
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.deepEqual(h.warnings(), [])
})

test('durable error streak survives reinstall instead of restarting from a live counter', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Read. 2. Patch. 3. Test.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  h.failTool(root, 'read_file')
  assert.equal(h.state(root).consecutiveErrorResults, 1)
  assert.equal(root.injected.length, 0)

  await h.restart()
  assert.equal(h.state(root).consecutiveErrorResults, 1)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())

  h.failTool(root, 'bash')
  assert.equal(h.state(root).consecutiveErrorResults, 2)
  assert.equal(root.injected.length, 1)
  assert.match(root.injected[0].content[0].text, /errors 2 times in a row/)
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.deepEqual(h.warnings(), [])
})

test('Executor control-tool misuse is not counted as an execution failure', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Read. 2. Patch. 3. Test.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)

  for (let index = 0; index < 2; index += 1) {
    run = await h.runTool(root, TOOL_HANDOFF, { plan: 'Executor must not hand off.' })
    assert.equal(run.ok, false)
    assert.match(run.error.message, /only be called by Planner/)
  }
  assert.equal(h.state(root).consecutiveErrorResults, 0)
  assert.equal(root.injected.length, 0)
  assert.equal(h.state(root).pending, null)

  h.failTool(root, 'read_file')
  assert.equal(h.state(root).consecutiveErrorResults, 1)
  assert.equal(root.injected.length, 0)
  h.failTool(root, 'bash')
  assert.equal(root.injected.length, 1)
  assert.match(root.injected[0].content[0].text, /errors 2 times in a row/)
  assert.deepEqual(h.warnings(), [])
})

function registerDummyTool(agent, name, counter) {
  return agent.ctx.tools.register({
    name,
    description: `test-only ${name}`,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute() {
      counter.count += 1
      return 'ok'
    },
  })
}

test('Planner read-only guard blocks mutations in Planner steps and same-step trailing calls', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  const writes = { count: 0 }
  const reads = { count: 0 }
  const edits = { count: 0 }
  const shells = { count: 0 }
  const unknown = { count: 0 }
  const d1 = registerDummyTool(root, 'write', writes)
  const d2 = registerDummyTool(root, 'read', reads)
  const d3 = registerDummyTool(root, 'str_replace_editor', edits)
  const d4 = registerDummyTool(root, 'bash', shells)
  const d5 = registerDummyTool(root, 'some_unknown_mcp_tool', unknown)

  // Normal Planner step: mutations blocked, read-only allowed, no friction counted.
  let res = await h.runTool(root, 'write', { path: 'x.txt', content: 'hi' })
  assert.equal(res.ok, false)
  assert.equal(res.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 0)

  res = await h.runTool(root, 'str_replace_editor', { command: 'str_replace', path: 'x.txt' })
  assert.equal(res.ok, false)
  assert.equal(res.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(edits.count, 0)

  res = await h.runTool(root, 'bash', { command: 'npm test' })
  assert.equal(res.ok, false)
  assert.equal(res.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(shells.count, 0)
  assert.equal(h.state(root).consecutiveErrorResults, 0)
  assert.equal(root.injected.length, 0)

  // Read-only mode is default-deny: an unrecognized/MCP/custom tool cannot
  // slip past by not appearing on a mutation denylist.
  res = await h.runTool(root, 'some_unknown_mcp_tool', {})
  assert.equal(res.ok, false)
  assert.equal(res.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(unknown.count, 0)
  assert.equal(h.state(root).consecutiveErrorResults, 0)

  assert.equal((await h.runTool(root, 'read', { path: 'x.txt' })).ok, true)
  assert.equal((await h.runTool(root, 'str_replace_editor', { command: 'view', path: 'x.txt' })).ok, true)
  assert.equal((await h.runTool(root, 'bash', { command: 'git status' })).ok, true)
  assert.equal(reads.count, 1)
  assert.equal(edits.count, 1)
  assert.equal(shells.count, 1)

  // Same-step trailing write right after handoff (lastUsed=planner, next=executor) is still blocked.
  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '1. Write file. 2. Run tests.' })).ok, true)
  res = await h.runTool(root, 'write', { path: 'x.txt', content: 'sneaky' })
  assert.equal(res.ok, false)
  assert.equal(res.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 0)

  // Monotonic tools.guard() still denies even if another pre-execute listener returns allow.
  const stopOverride = root.ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }), { prepend: true })
  res = await h.runTool(root, 'write', { path: 'x.txt', content: 'override' })
  assert.equal(res.ok, false)
  assert.equal(res.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 0)
  stopOverride()

  // Once Executor's request/header arrives (lastUsed=executor, next=executor), writes and shell run.
  h.requestHeader(root)
  assert.equal((await h.runTool(root, 'write', { path: 'x.txt', content: 'ok' })).ok, true)
  assert.equal((await h.runTool(root, 'bash', { command: 'npm test' })).ok, true)
  assert.equal(writes.count, 1)
  assert.equal(shells.count, 2)

  // Same-step trailing write right after replan (lastUsed=executor, next=planner) is blocked.
  assert.equal((await h.runTool(root, TOOL_REPLAN, { reason: 'r', summary: 's' })).ok, true)
  res = await h.runTool(root, 'write', { path: 'x.txt', content: 'after-replan' })
  assert.equal(res.ok, false)
  assert.equal(res.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 1)

  d1(); d2(); d3(); d4(); d5()
  assert.deepEqual(h.warnings(), [])
})

test('enforcePlannerReadOnly: false restores prompt-only agreement', async () => {
  const { h, root } = await boot({ enforcePlannerReadOnly: false })
  await enable(h, root)
  h.requestHeader(root)
  const writes = { count: 0 }
  const dispose = registerDummyTool(root, 'write_file', writes)
  const run = await h.runTool(root, 'write_file', { path: 'x.txt' })
  assert.equal(run.ok, true)
  assert.equal(writes.count, 1)
  assert.match(root._internal.sections[0].text(), /not a technical sandbox/)
  dispose()
  assert.deepEqual(h.warnings(), [])
})

test('plannerAllowedTools admits named third-party read tools without overriding DSH blocks', async () => {
  const { h, root } = await boot({
    plannerAllowedTools: ['mnemon_document_search', 'write', 'bash'],
  })
  await enable(h, root)
  h.requestHeader(root)
  const reads = { count: 0 }
  const writes = { count: 0 }
  const shells = { count: 0 }
  const unknown = { count: 0 }
  const disposeRead = registerDummyTool(root, 'mnemon_document_search', reads)
  const disposeWrite = registerDummyTool(root, 'write', writes)
  const disposeShell = registerDummyTool(root, 'bash', shells)
  const disposeUnknown = registerDummyTool(root, 'some_other_mcp_tool', unknown)

  assert.equal((await h.runTool(root, 'mnemon_document_search', { query: 'x' })).ok, true)
  assert.equal(reads.count, 1)

  const deniedUnknown = await h.runTool(root, 'some_other_mcp_tool', {})
  assert.equal(deniedUnknown.ok, false)
  assert.equal(deniedUnknown.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(unknown.count, 0)

  const deniedWrite = await h.runTool(root, 'write', { path: 'x.txt' })
  assert.equal(deniedWrite.ok, false)
  assert.equal(deniedWrite.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 0)

  const deniedShell = await h.runTool(root, 'bash', { command: 'npm test' })
  assert.equal(deniedShell.ok, false)
  assert.equal(deniedShell.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(shells.count, 0)
  assert.equal((await h.runTool(root, 'bash', { command: 'git status' })).ok, true)
  assert.equal(shells.count, 1)

  disposeRead()
  disposeWrite()
  disposeShell()
  disposeUnknown()
  assert.deepEqual(h.warnings(), [])
})

test('periodic Executor checkpoint returns to Planner once and rearms after handoff', async () => {
  const { h, root } = await boot({ maxExecutorStepsPerHandoff: 3 })
  await enable(h, root)
  h.requestHeader(root)
  const reads = { count: 0 }
  const dispose = registerDummyTool(root, 'read', reads)

  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '1. Investigate and fix.' })).ok, true)

  // One request/header opens the Executor series; the following steps reuse
  // it, as the real DSH tool loop does (no per-step request/header).
  h.requestHeader(root)
  assert.equal((await h.runTool(root, 'read', {})).ok, true)
  h.endStep(root)
  assert.equal(h.state(root).executorStepsSinceHandoff, 1)
  assert.equal(root.injected.length, 0)
  assert.equal((await h.runTool(root, 'read', {})).ok, true)
  h.endStep(root)
  assert.equal(h.state(root).executorStepsSinceHandoff, 2)
  assert.equal(root.injected.length, 0)
  // A header alone (same series) is not an Executor step.
  h.requestHeader(root)
  assert.equal(h.state(root).executorStepsSinceHandoff, 2)

  // Step 3's tools/result schedules the checkpoint outside session/event,
  // before the step has ended. DSH forbids appending during event publication,
  // so the switch cannot wait for step/end.
  assert.equal((await h.runTool(root, 'read', {})).ok, true)
  assert.equal(root.injected.length, 1)
  assert.equal(root.injected[0].source.kind, CHECKPOINT_SOURCE)
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.match(contextOf(root), /reviewing: yes/)
  h.endStep(root)
  assert.equal(h.state(root).executorStepsSinceHandoff, 3)
  assert.deepEqual(h.state(root).pending, PLANNER)

  // Repeated step/end does not double-inject.
  h.endStep(root)
  assert.equal(root.injected.length, 1)

  // Committing the checkpoint message persists checkpointLatch and keeps reviewing: yes.
  h.append(root, 'user/message', root.injected[0])
  assert.equal(h.state(root).checkpointLatch, true)
  assert.match(contextOf(root), /reviewing: yes/)

  // Next handoff resets counter and rearms checkpoint.
  h.requestHeader(root)
  assert.equal(h.state(root).executorStepsSinceHandoff, 0)
  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '2. Continue.' })).ok, true)
  assert.equal(h.state(root).checkpointLatch, false)
  h.requestHeader(root)
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await h.runTool(root, 'read', {})).ok, true)
    h.endStep(root)
  }
  assert.equal(root.injected.length, 2)
  assert.equal(root.injected[1].source.kind, CHECKPOINT_SOURCE)

  // A step without any tool results does not trigger checkpoint.
  h.requestHeader(root)
  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '3. Finish with text.' })).ok, true)
  h.requestHeader(root)
  for (let i = 0; i < 3; i += 1) {
    h.endStep(root)
  }
  assert.equal(root.injected.length, 2)
  dispose()
  assert.deepEqual(h.warnings(), [])
})

test('checkpoint scheduled mid-step lets sibling Executor calls finish before guarding Planner', async () => {
  const { h, root } = await boot({ maxExecutorStepsPerHandoff: 2 })
  await enable(h, root)
  h.requestHeader(root)
  const writes = { count: 0 }
  const edits = { count: 0 }
  const shells = { count: 0 }
  const d1 = registerDummyTool(root, 'write', writes)
  const d2 = registerDummyTool(root, 'edit', edits)
  const d3 = registerDummyTool(root, 'bash', shells)

  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '1. Batch edit and verify.' })).ok, true)
  h.requestHeader(root)

  // Step 1 finishes normally.
  assert.equal((await h.runTool(root, 'write', { path: 'a.js' })).ok, true)
  h.endStep(root)
  assert.equal(h.state(root).executorStepsSinceHandoff, 1)
  assert.equal(root.injected.length, 0)

  // Step 2 (threshold step) has 3 sibling calls: first call triggers checkpoint
  // and switches pending to Planner, while the remaining sibling calls of the
  // SAME Executor step must still be allowed to finish without hitting the guard.
  assert.equal((await h.runTool(root, 'write', { path: 'props.js' })).ok, true)
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.equal(root.injected.length, 1)
  assert.equal(root.injected[0].source.kind, CHECKPOINT_SOURCE)

  assert.equal((await h.runTool(root, 'edit', { path: 'buildings.js' })).ok, true)
  assert.equal((await h.runTool(root, 'bash', { command: 'npm test' })).ok, true)
  assert.equal(writes.count, 2)
  assert.equal(edits.count, 1)
  assert.equal(shells.count, 1)
  assert.equal(root.injected.length, 1)

  // As soon as the step ends (even before request/header commits Planner),
  // the temporary mid-step exemption clears and mutations are blocked again.
  h.endStep(root)
  let blocked = await h.runTool(root, 'write', { path: 'after-step-end.js' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 2)

  h.append(root, 'user/message', root.injected[0])
  h.requestHeader(root)
  blocked = await h.runTool(root, 'write', { path: 'planner-step.js' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 2)

  // Explicit replan in an Executor step must still block trailing writes immediately.
  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '2. Retry.' })).ok, true)
  h.requestHeader(root)
  assert.equal((await h.runTool(root, TOOL_REPLAN, { reason: 'r', summary: 's' })).ok, true)
  blocked = await h.runTool(root, 'write', { path: 'after-replan.js' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 2)

  d1(); d2(); d3()
  assert.deepEqual(h.warnings(), [])
})

test('checkpoint mid-step keeps Executor role for sibling control tools', async () => {
  const { h, root } = await boot({ maxExecutorStepsPerHandoff: 1 })
  await enable(h, root)
  h.requestHeader(root)
  const writes = { count: 0 }
  const dispose = registerDummyTool(root, 'write', writes)

  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '1. Execute.' })).ok, true)
  h.requestHeader(root)

  // The first tool result of the threshold step switches pending to Planner.
  assert.equal((await h.runTool(root, 'write', { path: 'a.js' })).ok, true)
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.equal(root.injected.length, 1)

  // A sibling control call is still the Executor's. Handoff must not be
  // accepted just because the model selection is already pending for Planner.
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: 'Executor must not hand off.' })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /only be called by Planner/)
  assert.deepEqual(h.state(root).pending, PLANNER)

  // Remaining sibling work from this Executor step can finish.
  assert.equal((await h.runTool(root, 'write', { path: 'b.js' })).ok, true)
  assert.equal(writes.count, 2)

  // The Executor can still deliberately return control for replanning.
  run = await h.runTool(root, TOOL_REPLAN, { reason: 'assumption failed', summary: 'wrote two files' })
  assert.equal(run.ok, true, run.error?.message)
  assert.deepEqual(h.state(root).pending, PLANNER)

  // An explicit replan still stops any trailing writes in the same step.
  const blocked = await h.runTool(root, 'write', { path: 'c.js' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 2)

  dispose()
  assert.deepEqual(h.warnings(), [])
})

test('friction mid-step lets sibling Executor calls finish before guarding Planner', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  const writes = { count: 0 }
  const dispose = registerDummyTool(root, 'write', writes)

  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '1. Try twice, then change approach.' })).ok, true)
  h.requestHeader(root)
  h.failTool(root, 'read_file')
  h.failTool(root, 'bash')
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.equal(root.injected.length, 1)

  // Friction switched the next step back to Planner mid-step. The rest of
  // this Executor step is still allowed to finish as Executor.
  assert.equal((await h.runTool(root, 'write', { path: 'a.js' })).ok, true)
  assert.equal(writes.count, 1)

  // Once the step ends, the same temporary exemption must be gone.
  h.endStep(root)
  let blocked = await h.runTool(root, 'write', { path: 'b.js' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 1)

  h.append(root, 'user/message', root.injected[0])
  h.requestHeader(root)
  blocked = await h.runTool(root, 'write', { path: 'c.js' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(writes.count, 1)

  dispose()
  assert.deepEqual(h.warnings(), [])
})

test('maxExecutorStepsPerHandoff: 0 disables periodic checkpoints', async () => {
  const { h, root } = await boot({ maxExecutorStepsPerHandoff: 0 })
  await enable(h, root)
  h.requestHeader(root)
  const reads = { count: 0 }
  const dispose = registerDummyTool(root, 'read', reads)
  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '1. Long run.' })).ok, true)
  h.requestHeader(root)
  for (let i = 0; i < 15; i += 1) {
    assert.equal((await h.runTool(root, 'read', {})).ok, true)
    h.endStep(root)
  }
  assert.equal(root.injected.length, 0)
  dispose()
})

test('mid-turn user messages return control to Planner when enabled', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  assert.equal((await h.runTool(root, TOOL_HANDOFF, { plan: '1. Edit code.' })).ok, true)
  h.requestHeader(root)
  assert.deepEqual(h.state(root).lastUsed, EXECUTOR)
  assert.equal(h.state(root).pending, null)

  // Non-user messages do not pull control back to Planner.
  h.claimUserMessage(root, { id: 'rc-1', role: 'user', content: [], source: { kind: 'runtime-context' } })
  h.claimUserMessage(root, { id: 'rv-1', role: 'user', content: [], source: { kind: REVIEW_SOURCE } })
  assert.equal(h.state(root).pending, null)

  // Real user interruption switches next step back to Planner immediately.
  h.claimUserMessage(root)
  assert.deepEqual(h.state(root).pending, PLANNER)

  // Opt-out leaves Executor selected.
  const off = await boot({ returnToPlannerOnUserMessage: false })
  await enable(off.h, off.root)
  off.h.requestHeader(off.root)
  assert.equal((await off.h.runTool(off.root, TOOL_HANDOFF, { plan: '1. Edit code.' })).ok, true)
  off.h.requestHeader(off.root)
  off.h.claimUserMessage(off.root)
  assert.equal(off.h.state(off.root).pending, null)
})

test('a new user turn restarts on Planner and resets per-turn orchestration state', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Do the work. 2. Test.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  assert.equal(h.state(root).handoffCount, 1)

  h.startTurn(root)
  // DSH claims the new turn's user message before reading the selection.
  // Our sync point is agent/inbox/claimed, not a session/event append.
  h.claimUserMessage(root)
  let state = h.state(root)
  assert.equal(state.activePlan, null)
  assert.equal(state.handoffCount, 0)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(state.lastUsed, EXECUTOR)

  h.requestHeader(root)
  const selectionsBefore = root.selections.length
  h.startTurn(root)
  assert.equal(root.selections.length, selectionsBefore)
  state = h.state(root)
  assert.deepEqual(state.lastUsed, PLANNER)
  assert.equal(state.pending, null)
  assert.deepEqual(h.warnings(), [])
})

test('a model switch compaction failure halts, rolls back, and can be re-enabled by /on', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Long change. 2. Verify.' })
  assert.equal(run.ok, true, run.error?.message)
  assert.deepEqual(h.state(root).pending, EXECUTOR)
  const selectionsBefore = root.selections.length

  h.append(root, 'turn/end', {
    turn: 1,
    reason: {
      kind: 'error',
      error: { code: 'MODEL_SWITCH_COMPACTION_FAILED', message: 'compaction failed' },
    },
  })
  // The rollback model selection is deferred until session/event publication
  // unwinds, because a Session cannot append reentrantly during that dispatch.
  await Promise.resolve()

  let state = h.state(root)
  assert.equal(state.halted, true)
  assert.equal(state.haltedMessage, 'compaction failed')
  assert.equal(state.enabled, true)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(state.lastUsed, PLANNER)
  assert.equal(state.activePlan.plan, '1. Long change. 2. Verify.')
  assert.equal(state.handoffCount, 1)
  assert.equal(root.selections.length, selectionsBefore + 1)
  assert.deepEqual(root.selections.at(-1), PLANNER)
  assert.deepEqual(h.toolNames(root), [])
  const status = (await h.sendCommand(root, '/orchestrator status')).result
  assert.equal(status.kind, 'success')
  assert.match(status.text, /paused \(model switch failed\)/)
  assert.match(status.text, /Reason: compaction failed/)

  const reenabled = (await h.sendCommand(root, '/orchestrator on')).result
  assert.equal(reenabled.kind, 'success', reenabled.text)
  state = h.state(root)
  assert.equal(state.enabled, true)
  assert.equal(state.halted, false)
  assert.equal(state.haltedMessage, null)
  assert.equal(state.activePlan, null)
  assert.equal(state.handoffCount, 0)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())
  assert.deepEqual(h.warnings(), [])
})

test('autoReview: false leaves Executor in place and does not steer a review', async () => {
  const h = createHarness()
  await h.install({ autoReview: false })
  const root = h.createAgent({ id: 'root' })
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Work. 2. Test.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)

  h.turnStopping(root)
  const state = h.state(root)
  assert.deepEqual(state.pending, PLANNER)
  assert.deepEqual(state.lastUsed, EXECUTOR)
  assert.equal(state.activePlan.plan, '1. Work. 2. Test.')
  assert.equal(state.enabled, true)
  assert.equal(root.steered.length, 0)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())
  assert.deepEqual(h.warnings(), [])
})

test('the maximum handoff budget is enforced before switching models', async () => {
  const h = createHarness()
  await h.install({ maxHandoffsPerTurn: 1, autoReview: false })
  const root = h.createAgent({ id: 'root' })
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. First pass.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  run = await h.runTool(root, TOOL_REPLAN, { reason: 'blocked', summary: 'needs a new plan' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  const selectionsBefore = root.selections.length
  run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Second pass.' })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /Handoff budget exhausted/)
  assert.equal(root.selections.length, selectionsBefore)
  assert.equal(h.state(root).pending, null)
  assert.deepEqual(h.state(root).lastUsed, PLANNER)
  assert.deepEqual(h.warnings(), [])
})

test('removing an agent drops its registrations without affecting another session', async () => {
  const { h, root } = await boot()
  const other = h.createAgent({ id: 'other' })
  await enable(h, root)
  await enable(h, other)
  assert.equal(root._internal.sections.length, 1)
  assert.equal(other._internal.sections.length, 1)
  assert.deepEqual(h.toolNames(root).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())

  h.removeAgent(root)
  assert.equal(root._internal.sections.length, 0)
  assert.equal(root._internal.contexts.length, 0)
  assert.deepEqual(h.toolNames(root), [])
  assert.deepEqual(h.toolNames(other).sort(), [TOOL_HANDOFF, TOOL_REPLAN].sort())
  assert.equal(other._internal.sections.length, 1)

  await h.sendCommand(other, '/orchestrator off')
  assert.equal(h.state(other).enabled, false)
  assert.deepEqual(h.warnings(), [])
})

test('issue #3: locked criteria require explicit waivers and block skip_review bypasses across turns', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)

  let run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '1. Save diagnostics. 2. Test at most 2 candidates.',
    acceptance_criteria: ['count <= 100', 'save diagnostics before editing'],
    max_candidates: 2,
    stage_gate: 'after baseline measurement',
  })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  assert.match(contextOf(root), /stage_gate: after baseline measurement/)
  assert.match(contextOf(root), /count <= 100/)

  // Domain metric exceeds threshold while tool exits 0 -> must NOT count as a tool error.
  const metricExec = { agent: root, name: 'bash', callId: 'call-metric', arguments: { command: 'scan' } }
  const metricResult = { isError: false, exitCode: 0, value: '{"count":101}', content: [] }
  const metricListeners = [...(root._internal.bus.get('tools/result') ?? [])]
  for (const fn of metricListeners) fn(metricExec, metricResult)
  h.append(root, 'tool/result', {
    message: { toolCallId: 'call-metric', isError: false, content: [] },
    exitCode: 0,
  })
  assert.equal(h.state(root).consecutiveErrorResults, 0)

  // Executor explicitly hands back at stage gate with raw evidence and open_items.
  run = await h.runTool(root, TOOL_REPLAN, {
    kind: 'stage_complete',
    reason: 'baseline scan complete',
    summary: 'count=101, recommend keep',
    evidence: ['report.json', 'compare.png'],
    open_items: ['count=101 exceeds <= 100'],
  })
  assert.equal(run.ok, true, run.error?.message)
  assert.match(run.value, /Kind: stage_complete/)
  assert.match(run.value, /Evidence: report\.json, compare\.png/)
  assert.match(run.value, /Open items: count=101 exceeds <= 100/)
  h.requestHeader(root)

  // Dropping a locked criterion without waiver is rejected.
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: 'Proceed anyway.',
    acceptance_criteria: ['save diagnostics before editing'],
  })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /Cannot drop locked acceptance_criteria/)

  // Raising max_candidates without waiver is rejected.
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: 'Generate a third candidate.',
    max_candidates: 3,
  })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /Cannot raise max_candidates/)

  // skip_review: true is rejected while criteria/open items/prior handoffs are active.
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: 'Wrap up silently.',
    skip_review: true,
  })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /skip_review: true is not allowed/)

  // Supplying an explicit waiver succeeds and stays visible across compaction.
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: 'Document exception and finalize.',
    acceptance_criteria: ['save diagnostics before editing'],
    waivers: [{
      criterion: 'count <= 100',
      baseline: '100',
      observed: '101',
      reason: 'verified reused UV island',
      evidence: 'diff.png',
    }],
  })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  h.append(root, 'compaction/summary', {})
  const ctxAfterCompact = contextOf(root)
  assert.match(ctxAfterCompact, /locked_criteria:\n- count <= 100\n- save diagnostics before editing/)
  assert.match(ctxAfterCompact, /waivers:\n- count <= 100: baseline=100, observed=101/)
  assert.match(ctxAfterCompact, /open_items:\n- count=101 exceeds <= 100/)

  // Turn 2 wrap-up still cannot skip review while open_items remain unresolved.
  h.startTurn(root)
  h.requestHeader(root)
  h.claimUserMessage(root)
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: 'Try skipping review in turn 2.',
    skip_review: true,
  })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /skip_review: true is not allowed/)
  assert.deepEqual(h.warnings(), [])
})

test('issue #3: skip_review is rejected after a prior handoff or when clearing open items', async () => {
  const { h, root } = await boot()
  await enable(h, root)
  h.requestHeader(root)

  // 首次 handoff 没有条件，允许 skip_review；本用例先正常交接一次。
  let run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. First pass. 2. Run checks.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)

  // 即使新 plan 没有任何条件，本回合已存在一次成功交接也不能跳过复核。
  run = await h.runTool(root, TOOL_REPLAN, { reason: 'adjust', summary: 'needs another pass' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '2. Second pass.',
    skip_review: true,
  })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /prior handoffs/)
  assert.equal(h.state(root).handoffCount, 1)
  assert.equal(h.state(root).pending, null)
  assert.deepEqual(h.state(root).lastUsed, PLANNER)

  // 正常继续并留下 open_items；随后想在同一次 handoff 里 clear + skip，
  // 必须按进入时的 state.openItems 拒绝，不能让 clear_open_items 洗掉限制。
  run = await h.runTool(root, TOOL_HANDOFF, { plan: '2. Second pass.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  run = await h.runTool(root, TOOL_REPLAN, {
    reason: 'needs follow-up',
    summary: 'left something open',
    open_items: ['resolve this'],
  })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '3. Finish and clear open items.',
    clear_open_items: true,
    skip_review: true,
  })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /skip_review: true is not allowed/)
  assert.deepEqual(h.state(root).openItems, ['resolve this'])

  // 新回合仍保留未决 open_items；在该回合 clear + skip 同样不可以。
  h.startTurn(root)
  h.requestHeader(root)
  h.claimUserMessage(root)
  run = await h.runTool(root, TOOL_HANDOFF, {
    plan: '4. Clear open items and skip review in the new turn.',
    clear_open_items: true,
    skip_review: true,
  })
  assert.equal(run.ok, false)
  assert.match(run.error.message, /skip_review: true is not allowed/)
  assert.deepEqual(h.state(root).openItems, ['resolve this'])
  assert.deepEqual(h.warnings(), [])
})

test('issue #3: non-zero exit codes with isError=false honor allowed_exit_codes and deduplicate by jobId', async () => {
  const { h, root } = await boot({ frictionThreshold: 2 })
  await enable(h, root)
  h.requestHeader(root)
  const run = await h.runTool(root, TOOL_HANDOFF, {
    plan: 'Run inspection commands.',
    allowed_exit_codes: [2],
  })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)

  const emitToolResult = (callId, exitCode, jobId) => {
    const exec = { agent: root, name: 'pwsh', callId, arguments: { command: 'test' } }
    const result = {
      isError: false,
      value: { kind: 'foreground', exitCode },
      meta: { exitCode, jobId },
      content: [],
    }
    for (const fn of [...(root._internal.bus.get('tools/result') ?? [])]) fn(exec, result)
    h.append(root, 'tool/result', {
      message: { toolCallId: callId, isError: false, content: [] },
      meta: { exitCode, jobId },
    })
  }

  // Expected non-zero exit code 2 stays OK.
  emitToolResult('c-allow', 2, 'job-allow')
  assert.equal(h.state(root).consecutiveErrorResults, 0)
  assert.equal(root.injected.length, 0)

  // Unexpected exit code 1 with duplicate jobId notifications counts only once.
  emitToolResult('c-fail-1a', 1, 'job-1')
  emitToolResult('c-fail-1b', 1, 'job-1')
  assert.equal(h.state(root).consecutiveErrorResults, 1)
  assert.equal(root.injected.length, 0)

  // A second distinct failing job hits frictionThreshold=2 and returns control to Planner.
  emitToolResult('c-fail-2', 1, 'job-2')
  assert.equal(h.state(root).consecutiveErrorResults, 2)
  assert.equal(root.injected.length, 1)
  assert.equal(root.injected[0].source.kind, FRICTION_SOURCE)
  assert.match(root.injected[0].content[0].text, /unexpected non-zero exit codes 2 times in a row/)
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.deepEqual(h.warnings(), [])
})

test('DSH job lifecycle events attach durable exit codes live and replay consistently', async () => {
  const { h, root } = await boot({ frictionThreshold: 2 })
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, TOOL_HANDOFF, {
    plan: 'Run two inspection commands.',
    allowed_exit_codes: [2],
  })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)

  const emitJobResult = (callId, jobId, exitCode) => {
    const job = { jobId, kind: 'pwsh', toolCall: { callId, rootCallId: callId } }
    h.append(root, 'job/registered', job)
    h.append(root, 'job/settled', { ...job, status: 'completed', detail: `exit code: ${exitCode}` })
    const exec = { agent: root, name: 'pwsh', callId, arguments: { command: 'run check' } }
    const result = { isError: false, value: { kind: 'foreground', exitCode }, content: [] }
    for (const fn of [...(root._internal.bus.get('tools/result') ?? [])]) fn(exec, result)
    h.append(root, 'tool/result', {
      message: { toolCallId: callId, isError: false, content: [] },
    })
  }

  // The job's durable exit code 2 is allowed; the live value alone does not
  // carry jobId, so a working link is what makes this classification succeed.
  emitJobResult('call-allow', 'job-allow', 2)
  assert.equal(h.state(root).consecutiveErrorResults, 0)
  assert.equal(root.injected.length, 0)

  emitJobResult('call-fail-1', 'job-1', 1)
  assert.equal(h.state(root).consecutiveErrorResults, 1)
  assert.deepEqual(h.state(root).seenFailedJobIds, ['job-1'])

  emitJobResult('call-fail-2', 'job-2', 1)
  assert.equal(h.state(root).consecutiveErrorResults, 2)
  assert.equal(root.injected.length, 1)
  assert.equal(root.injected[0].source.kind, FRICTION_SOURCE)
  assert.match(root.injected[0].content[0].text, /unexpected non-zero exit codes 2 times in a row/)
  assert.deepEqual(h.state(root).pending, PLANNER)
  assert.deepEqual(h.warnings(), [])
})

test('goal tools are only allowed for Planner after the handoff budget is exhausted', async () => {
  let { h, root } = await boot({ maxHandoffsPerTurn: 1, autoReview: false })
  await enable(h, root)
  h.requestHeader(root)
  let run = await h.runTool(root, 'create_goal', { objective: 'Finish later', max_goal_rounds: 2 })
  assert.equal(run.ok, false)
  assert.equal(run.error.code, PLANNER_READ_ONLY_CODE)
  assert.match(run.error.message, /only available to Planner when the handoff budget is exhausted/)

  run = await h.runTool(root, 'update_goal', { goal_id: 'g', revision: 1, action: 'complete' })
  assert.equal(run.ok, false)
  assert.notEqual(run.error.code, PLANNER_READ_ONLY_CODE)

  run = await h.runTool(root, TOOL_HANDOFF, { plan: '1. Do the work.' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)
  run = await h.runTool(root, TOOL_REPLAN, { reason: 'blocked', summary: 'needs follow-up' })
  assert.equal(run.ok, true, run.error?.message)
  h.requestHeader(root)

  run = await h.runTool(root, 'create_goal', { objective: 'Finish later', max_goal_rounds: 2 })
  assert.equal(run.ok, false)
  assert.notEqual(run.error.code, PLANNER_READ_ONLY_CODE)
  assert.match(run.error.message, /unknown tool: create_goal/)
  assert.equal(h.state(root).handoffCount, 1)
  assert.equal(h.state(root).pending, null)
})

test('/orchestrator config shows, validates, saves through configEditor, and resets defaults', async () => {
  const { h, root } = await boot({ autoReview: false, maxHandoffsPerTurn: 4 })
  let out = await h.sendCommand(root, '/orchestrator config')
  assert.equal(out.result.kind, 'success', out.result.text)
  let shown = JSON.parse(out.result.text)
  assert.equal(shown.autoReview, false)
  assert.equal(shown.maxHandoffsPerTurn, 4)
  assert.equal(shown.frictionThreshold, 2)
  assert.equal(h.configEditor.calls.length, 0)

  out = await h.sendCommand(root, '/orchestrator config set maxHandoffsPerTurn=0')
  assert.equal(out.result.kind, 'error')
  assert.match(out.result.text, /expected a positive integer/)
  assert.equal(h.configEditor.calls.length, 0)

  out = await h.sendCommand(
    root,
    '/orchestrator config set autoReview=true maxHandoffsPerTurn=9 frictionThreshold=3 '
    + 'enforcePlannerReadOnly=false maxExecutorStepsPerHandoff=0 '
    + 'returnToPlannerOnUserMessage=false '
    + 'plannerAllowedTools=mnemon_document_search,mcp_read',
  )
  assert.equal(out.result.kind, 'success', out.result.text)
  let saved = JSON.parse(out.result.text)
  assert.equal(saved.autoReview, true)
  assert.equal(saved.maxHandoffsPerTurn, 9)
  assert.equal(saved.frictionThreshold, 3)
  assert.equal(saved.enforcePlannerReadOnly, false)
  assert.equal(saved.maxExecutorStepsPerHandoff, 0)
  assert.equal(saved.returnToPlannerOnUserMessage, false)
  assert.deepEqual(saved.plannerAllowedTools, ['mnemon_document_search', 'mcp_read'])
  const edit = h.configEditor.calls.at(-1)
  assert.equal(edit.entry, h.configEditor.entry)
  assert.equal(edit.next.maxHandoffsPerTurn, 9)
  assert.equal(edit.next.enforcePlannerReadOnly, false)
  assert.deepEqual(edit.next.plannerAllowedTools, ['mnemon_document_search', 'mcp_read'])

  out = await h.sendCommand(root, '/orchestrator config reset')
  assert.equal(out.result.kind, 'success', out.result.text)
  saved = JSON.parse(out.result.text)
  assert.deepEqual(saved, normalizeConfig({}))
  assert.equal(h.configEditor.calls.length, 2)

  const originalGet = h.ctx.get
  h.ctx.get = (name) => (
    name === 'configEditor' ? undefined : originalGet.call(h.ctx, name)
  )
  out = await h.sendCommand(root, '/orchestrator config set autoReview=true')
  assert.equal(out.result.kind, 'error')
  assert.match(out.result.text, /configEditor or the plugin entry is unavailable/)
  h.ctx.get = originalGet
  assert.deepEqual(h.warnings(), [])
})
