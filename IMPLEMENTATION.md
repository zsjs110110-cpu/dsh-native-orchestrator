# 实现与技术参考

本文保存 README 精简前的技术细节，面向维护者与测试人员。安装和快速使用见 [README](README.md)，版本变动见 [CHANGELOG](CHANGELOG.md)。历史验收不等于当前版本全面真机验证。

> 状态：当前实现通过 111 项单元 / 集成 / DOM 交互测试与客户端构建。`main` 已包含缓存优化，以及 Planner 只读护栏、周期性 Executor 复核、用户中途插话切回 Planner 和 Executor `replan_triggers` 重放。此前 `82dd39f`（验收代码 `8822afc`，72 项测试）已在 Desktop profile 完成真机验收（结论 **PASS**，见 [ACCEPTANCE-20261219.md](ACCEPTANCE-20261219.md)）；真机验收脚本见 [TEST-PLAN.md](TEST-PLAN.md)。2026-12-20 又修复了实际会话暴露的周期复核重入写入、第三方 `compress` 后的计划重放缺失和若干护栏误报；其中**周期复核重入修复已在重启后的真实 DSH 会话与真实模型上复测通过**（24 次 `read` 后触发 checkpoint），其余修复仍仅经本地模拟 Host / jsdom 与旧日志离线重放验证。2026-12-21 的 PR #2 修复了 checkpoint 在 Executor 步中途切回 Planner 后误拦同一步兄弟调用的问题，并把同类单步收尾豁免覆盖到摩擦回退、校正中途步内控制工具的角色判断；这些修复仅由模拟 Host 与回归测试覆盖，尚未重装做真机复测。2026-12-23 的 PR #4 新增跨交接的验收条件/候选上限/豁免、阶段交回、反顺从复核与结构化退出码分类，并修正 skip_review 的 prior-handoff 与 clear_open_items 绕过；这些改动仍仅经模拟 Host 与单元测试覆盖，尚未重装做真机复测。2026-12-24 的 0.2.1 修复真实会话 e91a 暴露的预算耗尽续接、跨回合验收约束丢失与 job 退码读取，新增 GUI 配置和 `/orchestrator config`，`stateVersion` 8；这些改动尚未重装真机复测。

## 界面与交互

1. 打开输入框的模型菜单，找到 **双模型编排 / Two-model orchestration** 一行，点击进入面板。
2. 分别选择 Planner 与 Executor 的模型；提供推理等级（effort）的模型会继续让你选择档位（或使用适配器默认）。
3. 点 **启用 / Enable**。启用后同一对话里的模型会按交接在两者之间切换；新的一轮用户消息总是先由 Planner 开始。
4. 面板可查看下一步/上一步角色、当前计划摘要、交接次数、自动复核状态；若处于暂停或压缩失败状态会显示原因和恢复入口。
5. 面板的 **配置… / Configure…** 打开配置页：可修改 `autoReview`、`maxHandoffsPerTurn`、`frictionThreshold`、`enforcePlannerReadOnly`、`maxExecutorStepsPerHandoff`、`returnToPlannerOnUserMessage`、`plannerAllowedTools`，并保存或恢复默认值。保存通过 DSH `configEditor` 写入当前 profile 并重载插件；整数在下限和格式不合法时会在提交前提示，读取失败提供重试。

面板直接调用 DSH 的 `/orchestrator` 命令，所以命令行的所有规则同样适用于界面。两种入口共用同一个模型目录服务。

键盘：`Tab` / `Shift+Tab` 在面板内循环移动焦点；方向键与 `Home`/`End` 在控件间导航（搜索框内仍用 `Home`/`End` 编辑文本）；`Escape` 在模型与 effort 子页中逐级返回，在编排面板主层由宿主模型菜单接管、返回模型菜单根层。命令回执会原样显示在面板内，包括宿主返回的 `Note:` 与 `Warning:` 行。模型目录部分供应商失败时，面板会提供刷新模型与重试入口：优先调用 DSH 共享目录控制器的 `refresh()`（0.3.0-rc.4 中这是 `modelDirectories` 的私有字段，已做能力检测），这样原生模型菜单也会更新；该入口不存在时退回直接请求目录，只更新当前插件面板的目录快照。

## 命令

```text
/orchestrator on planner=<provider>/<model>[@<effort>] executor=<provider>/<model>[@<effort>]
/orchestrator on      复用本会话已保存的路由，并从 Planner 重新开始
/orchestrator off     关闭编排；不改变当前模型
/orchestrator status  查看路由、下一角色、计划摘要、交接预算和暂停原因
/orchestrator config                     显示完整配置 JSON
/orchestrator config set key=value ...   改写配置并重载
/orchestrator config reset               恢复 bundle 默认值并重载
```

路由按第一个 `/` 切分 provider 与 model；effort 取 model 部分最后一个 `@` 后的内容。命令只对顶层会话生效，子代理会话会被拒绝。
`config` 的键值与配置表一致：布尔值只接受 `true`/`false`，三个整数按字段下限校验，`plannerAllowedTools` 用逗号分隔并去重；重复键、未知键和越界值返回错误。保存通过 DSH `configEditor.edit()`；普通字段变更会重启插件。

## 两条控制工具

启用且未暂停时，顶层会话会获得两个工具；关闭、暂停或手动切出路由时它们自动从工具列表消失。

- `orchestrator_handoff`（Planner）：提交 `plan`、可选 `replan_triggers`、可选 `acceptance_criteria`（跨交接锁定的可量化验收条件）、可选 `max_candidates`、可选 `waivers`（放宽/移除锁定条件或提高候选上限时必须显式给出 `criterion`/`baseline`/`observed`/`reason` 及可选 `evidence`）、可选 `stage_gate`（阶段里程碑）、可选 `allowed_exit_codes`（视为预期的非零退出码）、可选 `clear_open_items`、可选 `skip_review`，把下一步交给 Executor。存在锁定验收条件、豁免记录、未决 `open_items` 或本回合已有交接时，禁止使用 `skip_review: true`。
- `orchestrator_replan`（Executor）：提交 `reason`、`summary`、可选 `kind`（`replan` 默认；到达 `stage_gate` 时用 `stage_complete`）、可选 `evidence`（原始测量/产物/截图路径）、可选 `open_items`（未达标或待决项），把控制权交回 Planner；原计划与锁定验收条件保留到下一次成功 handoff。

如果调用者与当前角色不符、计划为空、参数超限或交接预算用完，工具会返回错误而不切换模型。

## 行为细节

- **交接预算**：每个 turn 最多 6 次成功 handoff（`maxHandoffsPerTurn`）。达到上限后 handoff 工具拒绝继续，运行时上下文标记 `handoff_budget_exhausted`；若 Planner 仍有工作，可使用 `create_goal`（可用时）创建 DSH 持续目标，或向用户报告未决项并请其继续，不再承诺“下一回合自动到来”。`update_goal` 始终可用，`create_goal` 仅预算耗尽时放行。新 `turn/start` 重置预算；若上一回合预算耗尽且尚未进入复核（`reviewLatch !== true`），即使 `openItems` 为空，`lockedCriteria`、`maxCandidates`、`waivers`、`lastEvidence` 也保留到新回合。
- **自动复核**：`autoReview`（默认开）且当前 handoff 未标记 `skip_review`，且手边没有已投递但尚未落账的复核消息时，Executor 停止后切回 Planner，并通过 `agent.steer` 让同一个 turn 继续。复核消息落为 `user/message` 后锁存；下一次成功 handoff 或新 turn 再解锁，避免重复复核死亡循环。复核步的运行时上下文会标出 `reviewing: yes`：消息尚未落账时由 live 的 `reviewPending` 补位，落账后由 projection 的 `reviewLatch` 接续。
- **摩擦回退与结构化退出码**：默认连续 2 个失败的执行工具结果（`frictionThreshold`）会把下一步切回 Planner，并注入一条带错误统计的用户消息。除 `isError` / `error` 外，插件还通过共享分类器（`src/tool-result.js`）读取 Host 在 `tool/result` 中提供的**结构化** `exitCode`/`exit_code` 与 `jobId`/`job_id`/`terminalId`/`terminal_id`（顶层或 `meta`/`message.meta`，绝不靠正则猜 stdout 文本）：预期非零退出码（`expectedExitCode: true` 或在 `allowed_exit_codes` 内）不算失败，同一失败 `jobId` 的重复通知只计一次，实时计数与会话重放完全一致（只读取 live/durable 两边都存在的字段；live-only 的 `value` 不读；0.2.1 起通过 job 生命周期事件补齐 durable 退码与 job 关联，见下）；退出码为 0 但业务指标超标属于验收问题（走锁定条件与阶段复核，不混入摩擦计数）。错误计数唯一来自 projection 的 `consecutiveErrorResults`，因此重启、暂停后与显示一致；插件不维护第二份计数。控制工具（handoff / replan）自身的误用拒绝不计入执行失败。在消息真正被会话接受前，用内存标记防止并行工具批次重复注入；接受后由 projection 的 `frictionLatch` 持久防重，下一次成功 handoff 清除。触发时当前 Executor 步里尚未执行的兄弟工具调用仍按 Executor 身份收尾（见下方只读护栏与状态存储说明）。
- **作业生命周期事件退码（0.2.1）**：DSH 对 pwsh 等作业写 `job/registered`（含 `jobId` 与 `toolCall.callId/rootCallId`）与 `job/settled`（含 `status`、`detail: "exit code: N"`、`toolCall`）。projection 用 `jobRuns`（最多 64 条；turn/start 与 on/off 清空）按 jobId 折叠关联；只有 `status === 'completed'` 且 `detail` 整体匹配 `/^\s*exit code:\s*(-?\d+)\s*$/i` 时记录退码，不解析 stdout/stderr。`tool/result` 到达时，live 路径从 `findJobRunForCall(state, exec.callId, exec.rootCallId)` 取 `jobId`/`exitCode`，durable 折叠从自身 `jobRuns` 取同一记录，因此 `allowed_exit_codes` 与按 jobId 去重无需 Host 在 `tool/result` 补字段即可生效，实时与重放一致；无 job 事件或格式不符时仍退回 `isError`。
- **跨交接约束锁定与反顺从复核**：Planner 在 `orchestrator_handoff` 提交的 `acceptance_criteria`、`max_candidates`、`waivers` 及 Executor 交回的 `open_items` 会跨交接（以及跨存在未决项或预算耗尽且未复核的新回合）持久保留并在 `<orchestrator_state>` 中固定回显。放宽/删除锁定条件或提高 `max_candidates` 必须附带显式 `waivers` 记录，否则工具层拒绝交接。`skip_review: true` 只允许本回合首次交接且进入时没有 criteria / waivers / open_items / max_candidates；同一次调用里的 `clear_open_items: true` 不会洗掉这条限制。`buildReviewMessage()` 与 `buildCheckpointMessage()` 均要求 Planner 把 Executor 的“建议保留/通过”视为未验证主张，独立对最终候选做只读证据核验（视觉任务须核对最终对比图）；复核提示还要求抽样“新”证据，并提醒若 Executor 已向用户给出完整最终答复，不要重复它。结构化退码来自 job 生命周期事件（见上）。
- **压缩失败**：若 `turn/end` 的错误码为 `MODEL_SWITCH_COMPACTION_FAILED`，projection 置 `halted` 并保留计划/交接计数；live 监听器尝试选回 `lastUsed` 模型。`/orchestrator on`（复用已保存路由）会清除暂停状态。
- **手动切换**：任一时刻用户通过原生模型选择器切到不属于已保存 Planner/Executor 的模型时，会话进入 `suspended`。选回任一路由后恢复；`/on` 会明确重新选择 Planner。
- **校验**：`/orchestrator on` 会调用 `ctx.llm.resolveModelInfo` 检查两个路由的 `contextWindow`；指定了 effort 时还检查该模型声明了该 effort。缺失或无效时拒绝启用。Executor 的 contextWindow 小于 Planner 时给出警告但不阻止启用。
- **同模型双 effort**：允许在同一个 provider/model 上选择两个不同 effort；插件会提示 DSH 将其视为同一模型，不会触发跨模型压缩门。
- **Planner 只读硬护栏**：默认开启（`enforcePlannerReadOnly: true`）。通过 `tools/pre-execute`（`prepend: true`）与单调 `agent.ctx.tools.guard()` 双重拦截 Planner 阶段的写文件、变更工具、非 `view` 的 `str_replace_editor`、PTC `run_code` 以及不能通过参数级只读白名单的 shell 命令。除显式审计的只读工具（含终端只读查询 `terminal_read` / `terminal_list`、`document_render`、`list_host`）和两个控制工具外，未知、MCP 与自定义工具默认拒绝，因此 `subagent`、`workflow`、`schedule_edit`、`job_kill` 等同样不可用；`create_goal` 只在 handoff 预算耗尽时放行，`update_goal` 始终放行（二者不修改工作区，DSH 自己的 goal 规则仍然适用）。被拒的 shell 命令提示使用 read/glob/grep，并说明保守白名单不支持变量赋值、script block、子表达式与重定向。同一步内 `orchestrator_handoff` / `orchestrator_replan` 后的尾随变更调用也会被拦下，直到对应 `request/header` 切到 Executor。若周期复核或摩擦回退在当前 Executor 步中途把下一步切到 Planner，尚未执行的同批兄弟调用仍按 Executor 身份收尾：只读护栏暂时放行，但 `orchestrator_handoff` 仍被拒，`orchestrator_replan` 仍可显式交回；显式 replan 成功或 `step/end` 后立即恢复护栏。被护栏拦截及控制工具误用不计入摩擦回退错误数。
- **周期性 Executor 复核**：默认每执行 `24` 个带工具结果的 Executor 步骤（`maxExecutorStepsPerHandoff: 24`，设 `0` 关闭）自动切回 Planner 并注入 `orchestrator:checkpoint` 复核提示，兜住编译/测试连续失败但不触发 `isError` 的场景。切换发生在第 24 步的第一个工具结果到达时（`tools/result`，早于 durable `tool/result` 与 `step/end`），**不能**放在 `session/event` 监听里调用 `agent.model.select()`：DSH 的 `SessionStore` 在发布事件期间禁止重入 append，旧实现在 `step/end` 切换会抛错并被吞掉，真实会话因而在 130 个工具步骤中从未触发。该步内已排队的其余兄弟工具调用仍按 Executor 身份收尾（除非中途显式 replan 立即恢复护栏，否则到 `step/end` 才恢复 Planner 只读护栏），控制工具也按实际执行角色校验，避免半途报错；下一步正式切回 Planner 复核。计数由 projection 在 `step/end` 根据该步是否出现过 Executor 的 `tool/result` 递增；`request/header` 只在真正切回 Planner 时清空计数（真实工具循环里同一个 header 可覆盖多个步骤）。
- **用户中途插话切回 Planner**：默认开启（`returnToPlannerOnUserMessage: true`）。在 `agent/inbox/claimed` 识别到真实 `user` 消息且当前处于 Executor 时，立即把下一步切回 Planner。
- **状态存储**：可重放的编排状态由 `orchestrator` session projection 从既有会话事件（`command/*`、`model/selection`、`request/header`、`tool/call`、`tool/result`、`user/message`、`turn/*`、`step/*`、`job/*`）折叠得到；不新增 session 事件类型，服务重启后可从日志重建。进程内保留三个“已排队/已注入但尚未落账”的窗口标记：`reviewPending`、`frictionLatched`、`checkpointPending`；消息落账后分别由 projection 的 `reviewLatch` / `frictionLatch` / `checkpointLatch` 接续。另有 live 单步临时标记 `midStepPlannerSwitch`：周期复核或摩擦回退在 Executor 步中途把下一步切到 Planner 时，用它放行当前步剩余的兄弟调用并按 Executor 身份校验控制工具；`step` 边界、显式 replan、回合结束或命令重置都会清除。projection 另有一个单步折叠位 `executorStepHadToolResult`（`tool/result` 置位、`step/end` 消费并清零，不写入 runtime-context）；`jobRuns` 保存最近的作业退码与调用关联（上限 64，turn/start 与 on/off 清空）。重启丢失未落账动作本身，不会改动 projection 状态。
- **清理**：插件卸载或 agent 销毁时注销提示词贡献、事件监听器和两个控制工具；不修改用户模型选择。

### 缓存友好性（已合入 `main`，尚未真机复测）

- DSH 的 `RuntimeContextProjection` 只在上下文内容变化时追加一次 runtime-context 快照。角色的切换仍需要快照，但计划全文不再每份复制：在最近一次成功 `orchestrator_handoff` 之后若未发生压缩，`<orchestrator_state>` 只保留 `active_plan` 指针（最新成功 handoff 调用的参数就是完整计划）；对 Executor 仍会保留简短的 `replan_triggers` 以防轻量模型忘记交回条件。`executorStepsSinceHandoff` 不写入 `<orchestrator_state>`，以免破坏每步快照去重。DSH 发生 `compaction/summary` 或 `compaction/prune` 后，`compactionEpoch` 增长，下一份快照自动恢复完整计划、触发条件和 `skip_review`。第三方 `compress` 工具（例如 billion-context）不写 DSH 的 compaction 事件，因此成功返回时也推进 `compactionEpoch`，下一份快照同样会恢复完整计划。
- `orchestrator` projection 当前为 `stateVersion: 8`：缓存优化时在 PR #1 的 v4 字段（`executorStepsSinceHandoff`、`checkpointLatch`）之上增加单步折叠位 `executorStepHadToolResult`，并把步骤计数从 `request/header` 改为 `step/end` 语义；v6 再把成功 `compress` 结果作为压缩边界并修正跨步计数条件；PR #4 的 v7 新增 `lockedCriteria`、`maxCandidates`、`waivers`、`openItems`、`lastEvidence`、`seenFailedJobIds`，折叠 handoff 的 acceptance_criteria / max_candidates / waivers / stage_gate / allowed_exit_codes / clear_open_items 与 replan 的 kind / evidence / open_items；v8 新增 `jobRuns`，从 `job/registered` 与 `job/settled` 折叠可重放的退码与调用关联。升级后旧检查点失效，会从会话日志重算；未压缩的会话不会因此丢计划，计划仍在 handoff 调用参数中。
- 协议文本从 1991 字符缩到 1783 字符（guard off 为 1776，关闭周期复核为 1749；已含 PR #4 补充的 `skip_review` 条件），两个控制工具的描述与参数说明同步收紧；Planner 指引更明确：只对低风险、完全确定、有客观检查的机械改动设置 `skip_review: true`，高级或不确定的工作保持复核。默认 `autoReview: true` 未改。
- 对原验收会话日志的离线重放（该日志没有 compaction 事件；使用本版代码）：6 份 runtime-context 中的 `<orchestrator_state>` 状态块合计从 3445 → 1287 字符（−2158，−62.6%）；4 份带计划快照从 817/816/790/804 字符降到 342/181/350/196 字符。这是状态块字符数，不含 DSH 其它上下文，不是 token 计费或 provider 缓存命中率；缓存优化合入后尚未在真实模型上重跑。
- 以上优化不能使不同 provider/model 共享 KV cache：每次真正换模型仍需重新预填充。想进一步省钱，应优先使用能力合适的同模型不同 effort（是否共享缓存取决于 provider），让 Planner 对确有把握的低风险机械改动设置 `skip_review`，或在能接受少一次复核时把包内配置的 `autoReview` 设为 `false`。

### 2026-12-20 实际会话故障修复（P0 周期复核已真机复测）

- **周期复核没有触发**：旧实现把切换写在 `session/event` 的 `step/end` 监听器里，而 DSH 的 `SessionStore` 在发布事件期间禁止重入 append；`agent.model.select()` 抛错后被捕获并复位 `checkpointPending`，因此真实会话执行了 130 个带工具结果的 Executor 步骤也没有触发一次。现在改为在 `tools/result` 处理器中判断并切换（此时不在 session append 发布窗口内），同时仍由 projection 的 `step/end` 计数；默认阈值从 12 调到 24。
- **第三方 `compress` 隐藏计划**：成功的 `compress` 工具调用现在也会推进 `compactionEpoch`，即使没有 DSH compaction 事件，下一次 runtime-context 也会重放完整活动计划、触发条件和 `skip_review`。
- **只读护栏兼容性**：`plannerAllowedTools` 可按精确工具名扩展 Planner 的只读白名单（不能绕过 `BLOCKED_TOOL_NAMES`、`str_replace_editor` 与 shell 参数检查）；同时放行 `Write-Host`。未知工具仍默认拒绝；任意第三方只读工具都需要显式配置。
- **复核抽查**：自动复核提示现在要求 Planner 至少对关键交付物或客观证据做一次只读抽查，不能仅凭 Executor 总结或压缩摘录放行。
- **离线重放验证**：用修改后的 projection 重放原会话日志，`executorStepsSinceHandoff` 的最大值仍为 130；`seq 870` 的成功 `compress` 结果使 `compactionEpoch` 变为 1；按该状态构建的 runtime-context 重新包含完整活动计划。这只是旧日志 + 新折叠代码的离线验证，不是已修插件在真实模型上的重跑。
- **真机复测（P0）**：2026-12-20 21:57 之后的新会话 `session-<redacted>` 中，Planner 为 `qwen-token-plan-individual-cn/qwen3.8-flash@high`、Executor 为 `qwen-token-plan-individual-cn/deepseek-v4.1-flash-1214@medium`；handoff 后 Executor 严格串行 24 次 `read`，第 24 次读取的 tool result 后切换回 Planner，并收到 `source.kind = orchestrator:checkpoint` 的消息「Executor has completed 24 steps since the last handoff (checkpoint limit 24). …」。触发时链尚未到 `END`，按测试要求停止读取。此前 21:24 在未重启进程里的 26 次 `read` 无 checkpoint，是因为运行的是旧模块；重启后复测确认 P0 修复生效。

### 2026-12-24 0.2.1：真机会话 e91a 反馈修复与 GUI 配置

- **预算耗尽后的续接**：上一轮 6/6 次 handoff 后，运行时上下文写 `report_unresolved_items_for_next_turn: yes`，Planner 尝试 `create_goal` 却被 Planner 只读护栏拒绝；最终只在文本中承诺“下一回合继续”，实际必须等用户发“继续”。现在上下文改为 `unresolved_items_remaining` 与 `next_turn_autocontinue: none` 的明确说明；Planner 在 `create_goal` 可用且预算耗尽时获准调用它，`update_goal` 始终获准；预算耗尽的拒绝文案也改为不要 handoff，而是报告剩余项或创建 goal。
- **跨回合验收约束**：上一轮 `handoffCount=6`、`lockedCriteria=6`、`openItems=[]` 时，`turn/start` 清掉了锁定条件。现在预算耗尽且尚未进入复核的回合在新 turn 中保留 `lockedCriteria`、`maxCandidates`、`waivers`、`lastEvidence`，即使 `openItems` 为空；已进入复核或未耗尽预算的回合仍按原行为清理。旧会话日志重放到 seq 1000 时可见 6 条锁定条件保留。
- **DSH job 生命周期退码**：真实会话中 110 个 PowerShell 作业有 5 个 exit=1 但 `message.isError=false`。0.2.1 读取 `job/registered` 与 `job/settled`（`status: completed`、`detail: "exit code: N"`），用 `toolCall.callId/rootCallId` 关联到 `tool/result`；`stateVersion` 升至 8 并保存至多 64 条 `jobRuns`。live 与 projection 使用同一 `findJobRunForCall` 记录及 `classifyToolResult`，因此允许退出码、job 去重、摩擦计数现已可用于带 job 事件的 shell，且重启重放一致。没有 job 事件时仍按 `isError`。
- **Planner 护栏提示**：不扩大 PowerShell 白名单（变量、script block、子表达式和重定向仍拒绝），但拒绝文案会明确说明边界并建议使用 read/glob/grep；预算耗尽时不再建议无法执行的 handoff。
- **复核文案**：`buildReviewMessage` 要求 `fresh` 的只读抽查证据；若 Executor 已经给用户完整最终答复，Planner 只补充简短验收结论或修正，避免重复长答复。
- **GUI 配置**：模型菜单编排面板新增「配置…」，可读/改 7 个配置项并保存或恢复默认值；通过 `/orchestrator config` 的命令通道取回 JSON，保存经 `ctx.get('configEditor').edit(ctx.fiber.entry, ...)` 写入当前 profile 并重载插件。面板校验整数下限、禁止保存非法值、显示失败与成功回执，并支持加载失败重试。`src/config.js` 导出 zod 4 Standard Schema `Config`，`index.js` 同步导出。
- **验证**：`npm run check` 通过客户端构建（`client.js` 约 72 KB）与 111/111 测试；新增 Config schema、命令解析、job 生命周期、预算约束保留、goal 工具门控、configEditor 保存/重置和配置 pane 交互测试。**本次未重装 profile、未进行新真机验收**；旧日志只用于离线重放。

## 配置

默认配置随 bundle 提供（`cordis.patch.yml` 的 `config`，经 `src/config.js` 规范化）：

```yaml
autoReview: true
maxHandoffsPerTurn: 6
frictionThreshold: 2
enforcePlannerReadOnly: true
maxExecutorStepsPerHandoff: 24
returnToPlannerOnUserMessage: true
plannerAllowedTools: []
```

- `autoReview`、`enforcePlannerReadOnly`、`returnToPlannerOnUserMessage`：布尔值。
- `maxHandoffsPerTurn`、`frictionThreshold`：正整数。
- `maxExecutorStepsPerHandoff`：非负整数（`0` 表示关闭周期性 Executor 复核）。
- `plannerAllowedTools`：字符串数组，默认 `[]`（示例：`['mnemon_document_search']`）；仅精确匹配的工具名可在 Planner 只读护栏下额外放行，不会覆盖已禁止的工具或 shell 参数只读检查。

在会话面板点击「配置…」即可在 GUI 修改这 7 项，保存或恢复默认会经 DSH `configEditor` 写回当前 profile 并重载插件；也可使用 `/orchestrator config`、`/orchestrator config set key=value ...` 或 `/orchestrator config reset`。`src/config.js` 导出 zod 4 的 Standard Schema `Config`（`~standard.validate`），默认值、类型与范围与 `normalizeConfig` 一致；普通字段变更会重启插件实例。直接修改包内 `cordis.patch.yml` 仅适用于开发/源码安装；非法配置会在激活或保存时失败并给出原因。

## 已知限制与安全性

- **Planner 只读护栏不是操作系统级安全沙箱**。启用 `enforcePlannerReadOnly: true` 时，插件在 DSH 工具流水线（`tools/pre-execute` + `agent.ctx.tools.guard()`）中拦截写文件、变更工具、PTC `run_code`、未知工具以及不满足参数级只读白名单的 shell 命令；被允许的只读命令仍按 DSH 的 permission / sandbox 执行。它用于防止 Planner 越权动手和模式坍缩，但不替代 DSH 自身的权限机制，也不构成 OS 内核隔离。
- **结构化退出码依赖 DSH 作业事件**：0.2.1 从 `job/registered` / `job/settled` 的 `toolCall` 关联与结算 detail 读取退出码（见「行为细节」）；只在 `job/settled.status === 'completed'` 且 detail 完整匹配 `exit code: N` 时生效，不读 live-only `tool/result.value.exitCode`，也不解析 stdout/stderr。无 job 事件、未结算或格式不符的工具仍按 `isError` 判定；`tool/result` 顶层或 `meta`/`message.meta` 的退码/job 字段只作为兼容回退，不构成功能前提。
- 编排发生在**同一个顶层会话**；子代理不会安装这些贡献，也不能使用 `/orchestrator` 开启编排。子代理的模型路由仍由 DSH 自己的 subagent 机制决定。
- **会带来额外模型调用和费用**。自动复核会在 Executor 结束后增加 Planner 的步骤；handoff/replan 以及其他正常步骤都由所选模型照常计费。切换模型可能让 DSH 用旧模型做压缩摘要（可能多次调用），并受 `compactionRetries` 影响。一次 turn 内最多 6 次成功交接，约等于最多 12 次换人；这不是 token 或金额上限。
- Executor 的上下文窗口更小可能在切换时触发摘要或失败；失败时编排会暂停，而不是自动强行继续。
- 目录刷新对 DSH 0.3.0-rc.4 的 `modelDirectories.catalog.refresh()` 是私有字段耦合：当前版本可用，未来 DSH 若改动会退回只刷新插件面板的路径，原生模型菜单不会同步。
- 第一版**没有**接入 DSH 的 plan mode，也没有做聊天内时间线、独立设置页或图形化状态面板；GUI 只有模型菜单中的入口与配置 pane。
- 本插件不发起任何自己的模型 API 请求，但有复核/交接时会正常触发 DSH 的模型步骤；所选模型由 DSH 现有适配器提供，数据去向与费用遵循你的 DSH 配置。
- 新增的 Planner 只读硬护栏、周期性 Executor 复核、用户中途插话切回 Planner 与 Executor `replan_triggers` 保留逻辑（PR #1），以及 2026-12-20 的第三方 `compress` 补偿与 `plannerAllowedTools` 等修复，仍只在本地模拟 Host、单元测试、jsdom 与旧日志离线重放中验证；其中**周期性 Executor 复核的重入修复已于 2026-12-20 在真实 DSH 运行时与真实模型上复测通过**。2026-12-21 的 checkpoint 中途角色/摩擦同一步收尾修复（PR #2）同样只经过模拟 Host 与回归测试，尚未重装真机复测。2026-12-23 的 PR #4（验收锁定、阶段门、反顺从复核、退码分类及审查修复）同样仅经模拟 Host 与单元测试验证，未重装真机复测。2026-12-24 的 0.2.1（job 生命周期退码、跨回合约束保留、goal 门控、复核文案、GUI 配置）仍仅经模拟 Host、单元测试与旧日志重放验证。

## 开发与验证

```bash
npm install
npm run build     # esbuild 打包 src/client -> client.js
npm test          # node:test；111 项
npm run check     # build + test
```

测试包括 bundle manifest / locale / icon、打包后的 Client 模块注册、路由与参数校验、projection 折叠与重放、协议文本、客户端工具函数，以及 `test/fake-dsh.js` 模拟 DSH Host 事件顺序后对插件装配、工具可见性、角色守卫、复核 latch、摩擦回退、turn 重置、压缩失败回滚和卸载清理的集成检查。缓存优化新增了对 `compactionEpoch`、压缩后完整计划重放、压缩前保留 plan 指针但不再重复计划文本的单元与集成断言。本轮审查修复还补了：同一 `request/header` 覆盖多个步骤时的周期复核回归、默认拒绝未知工具、Planner 禁用 PTC `run_code`，以及 shell 参数绕过（`env`、`rg --pre`、`git --output`、`go env -w`、`sort --compress-program`、PowerShell 脚本块和子表达式）的拒绝用例。2026-12-20 又补了 `tools/result` 周期复核触发、`session/event` 发布期间重入写入的模拟守卫、成功/失败 `compress` 的 epoch 断言、`plannerAllowedTools`、`Write-Host` 与复核抽查文案测试。2026-12-21 的 PR #2 补了 checkpoint 中途切回 Planner 后控制工具角色校验、摩擦回退同一步兄弟调用收尾、四个新只读工具与同一步回归用例。2026-12-23 的 PR #4 补了验收条件锁定/waiver/阶段门/open_items 回放、skip_review 的 prior-handoff 与 clear_open_items 回归，以及真实 DSH `meta` 退码字段与 live-only `value` 不读取的分类测试。2026-12-24 的 0.2.1 又补了 DSH `job/registered` → `job/settled` → `tool/result` 的 live/durable 退码与 turn 重置、预算耗尽后的新回合约束保留、`create_goal`/`update_goal` 的预算门控、`/orchestrator config` 与 fake `configEditor`、`Config` Standard Schema 校验，以及配置 pane 的加载/校验/保存/重置 DOM 流程。`test/pane-dom.test.js` 使用 jsdom 挂载真实打包后的 Client，覆盖草稿初始化/跟随、提交流程、暂停状态、目录刷新竞态、初始错误恢复、Tab/Escape 与迟到焦点。模拟 Host 与 jsdom 不替代真实 DSH 运行时验证；2026-12-19 的真机验收记录见 [ACCEPTANCE-20261219.md](ACCEPTANCE-20261219.md)。

主要文件：

- `src/plugin.js`：Host 入口、命令、动态工具、live 事件桥接。
- `src/projection.js`：`orchestrator` projection 的状态与视图。
- `src/client/`：模型菜单入口、配置 pane、语言与样式。
- `DESIGN.md`、`AUDIT-20261219.md`、`AUDIT-IMPLEMENTATION-20261219.md`：设计草案与两轮审计记录。
- `TEST-PLAN.md`：给已开启编排模式的真机测试会话使用的验收脚本。
- `ACCEPTANCE-20261219.md`：2026-12-19 真机验收记录（被测代码 `8822afc`）。

历史验收记录中的短提交号指向压平前的快照，不代表当前分支仍包含这些提交。
