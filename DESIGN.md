# DSH 原生 Orchestrator 设计方案（含模型选择器 GUI）

- 状态：**方案 rev2；已按本案实现 v0.1.0**（2026-12-19：Host、Client、测试、Desktop profile 部署与真机验收 PASS；验收代码 `8822afc`，`main` 文档提交 `82dd39f`。缓存优化随后合入 `main`（`391a6a3`），尚未重新做真机复测。2026-12-20 又按实际会话证据修复周期复核重入写入、第三方 `compress` 补偿等，`stateVersion` 升至 6；其中周期复核重入修复已于 2026-12-20 在重启后的真实会话中复测通过，其余修复尚未真机复测。2026-12-21 PR #2 修复 checkpoint 在 Executor 步中途切回 Planner 后的同一步护栏/控制工具角色竞态，并覆盖摩擦回退路径，测试 91/91；亦未真机复测。2026-12-23 PR #4 加入跨交接验收条件/候选上限/豁免、阶段门、反顺从复核与结构化退码分类，`stateVersion` 7，测试 100/100；仍仅经模拟 Host 与单元测试，未真机复测。2026-12-24 的 0.2.1 修复真实会话 e91a 暴露的预算耗尽、跨回合约束与 job 退码问题，加入 GUI 配置，`stateVersion` 8，测试 111/111，见 §17；未重装真机复测。第 17 节为 2026-12-24 最新增补，与旧节冲突处以它为准）
- 审计：`AUDIT-20261219.md`（Qwen，2026-12-19）；本版逐条核对、修订后的设计。
- 日期：2026-12-19
- 目标：DeepSeek Harness（DSH）0.3.0-rc.4，Desktop profile
- 暂定包名：`dsh-native-orchestrator`（npm 上未被占用；`dsh-orchestrator` 已有其他项目）

## 1. 一句话方案

做一个轻量的 **Host + Client DSH bundle**：让同一个会话按角色切换模型，而不是把工作丢给子代理；并把开关和两条路由接进输入框旁的模型选择器（第 4 节）。

用户显式开启后，会话处于 Planner（规划/复核）或 Executor（执行）角色；两个角色共享同一份会话上下文，靠 DSH 原生的 `agent.model.select()` 在 step 边界换模型，靠普通工具完成交接。不新增 agent preset，不替换 DSH 的提示词、工具或压缩，不并行，也不创建子代理。

## 2. 背景：做的是哪一种“双模型”

Antigravity 官方把这种模式叫 **Orchestrator**：Planner 负责探索、写计划和复核，Executor 负责搜索、编辑、构建和测试；遇到阻碍时 Executor 交回 Planner 修改计划，改完后再次交给 Executor。它是同一会话内的双向交接，不是“每次调用一个更强的顾问”的 Advisor 模式。

本方案对应前者。Claude Code 的 `/advisor` 是另一种东西：主模型不变，在某个时刻请一个顾问阅读完整对话并返回建议，主模型自己继续。它不在这份方案的第一版范围内（可作为后续的一个独立模式）。

### 2.1 与 `dsh-antigravity-preset` 的差别

社区插件 `dsh-antigravity-preset` 0.8.7 已经实现了 Orchestrator，而且功能更全（还有 Swarm、focus、多段压缩等）。它值得借鉴的是“要做什么”，本方案换的是“怎样贴合 DSH”：

| 维度 | `dsh-antigravity-preset` | 本方案 |
|---|---|---|
| 接入方式 | 新增一个完整的 agent preset，使用它就要用这套完整配置 | Host 行为 + Client 菜单，挂在用户现有 preset 的会话上 |
| 提示词 | 从 Antigravity 实机数据提取的 Gemini system prompt | 不搬运；DSH 自己的 prompt 不变，只追加一小段模型中立的角色协议 |
| 工具 | 用 DSH 的 fs/shell 重写 6 个与 Antigravity 同名的工具 | 不重写任何现有工具；只增加 2 个编排控制工具 |
| Planner 只读 | 用工具名列表和 shell 文本启发式在 `tools/pre-execute` 拦截 | 第一版只做提示词软约束，不假装是安全边界 |
| 状态 | 插件自己的事件记录 + projection，部分配置写 storage | 唯一持久来源是 session log；用 projection 从已有事件推导，不新增事件类型 |
| 上下文压缩 | 自带 300k 阈值的软压缩并重注入计划 | 完全交给 DSH 自己的压缩，只在压缩后重新提供当前计划 |
| 复核 | 单独的 reviewing 阶段 | 复核用同一个 Planner 角色，不额外造状态 |
| 范围 | 一整套“像 Antigravity”的替换层 | 一个小而独立的编排插件 |

这样做的主要收益是：升级 DSH 时依赖面更小；用户现有的提示词、工具、权限格式和压缩策略不被打断；两个模型只是在某些步骤换一个 `ModelSelection`，故障面也更窄。

## 3. 用户看到什么

默认关闭。用户在自己的会话里输入（路由示例，不是具体模型推荐）：

```text
/orchestrator on planner=<provider>/<model>[@<effort>] executor=<provider>/<model>[@<effort>]
/orchestrator on        # 复用本会话上一次保存的路由，重新进入自 Planner 开始的状态
/orchestrator off
/orchestrator status
```

路由用 DSH 的实际 provider id 和 model id，可用 effort 必须是该模型在 DSH 中实际提供的 effort；插件不猜能力，也不把展示名当 id。比较是否为同一模型时比较 DSH 规范化后的完整选择（provider、model、effort）。两条有效选择完全相同时直接报错：那是单模型，没有编排收益。

`on` 先完成校验，再把**下一次尚未开始准备的 step** 的模型设为 Planner。已经在跑的 step 不会被中途换模型。`off` 不修改当前模型，也不清除已保存的两条路由，只退出编排，把模型控制权交还用户；如果希望回到之前的模型，用户自己选即可。

`status` 至少显示：启用或已暂停、两条路由、当前角色、当前计划摘要、本回合已用交接数。`/orchestrator` 命令及其输出只落在 session log 的 command 事件里，不会作为用户消息发给模型。

### 角色与状态

不另存一份会漂移的 phase。角色直接从 DSH 现有的 `modelSelection` 投影推导，但必须区分它的两个时点：

| 读法 | 定义 | 用途 |
|---|---|---|
| 下一步角色 `nextRole` | `pending ?? lastUsed` 与两条路由比较 | 工具执行时的角色校验（与 `agent.model.current()` 一致）、`status` 的“下一步” |
| 上一步角色 `lastRole` | `lastUsed` 与两条路由比较 | `agent/turn-stopping` 判断刚结束的是谁、界面上的“上一条由谁回答” |

每次 `select()` 后到对应 `request/header` 写入前，`next` 已是新模型而 `lastUsed` 还是旧模型；这是正常的 split 状态，不能把“当前角色”当单值。`useProjection('modelSelection')` 的 wire 字段是 `lastUsed` 和 `next`，两者都可能为 `undefined`，使用时要判空。

编排是否生效另由配置门和状态门决定：`enabled` 来自命令；`halted` 来自模型切换失败事件；用户手动选到两条路由之外的模型会被视为接管，记作 `suspended`，不自动改回。`suspended` / `halted` 时提示词、工具和控制钩子都不生效，直到下一次成功的 `/orchestrator on`。这两个门不是新的角色状态，分别从模型选择与错误事件推导。GUI 摘要显示“关闭 / 已启用 / 已暂停 · 手动切换 / 已暂停 · 切换模型失败”，都不是独立 phase。复核也不是状态，只是 Planner 角色收到的上下文消息。

“两条路由不完全相同”按完整三元组比较：允许同 provider、同 model、只换 effort。这种组合在 DSH 里不发换模型通知、也不经过后文的换模型压缩门，可作为便宜的降级模式；UI 应标注“同模型 · 双档位”，不把它叫作“两个模型”。

## 4. 模型选择器里的 GUI

### 4.1 可行性：可以，而且有现成的官方扩展槽

本机 DSH 0.3.0-rc.4 的 Client 里，输入框旁的模型选择器由 `dsh-client-ui-model-selection` 提供，并给插件留了两个 **session-scoped** 槽（已在运行中的 Client 的 Slots 里核实）：

- `conversation.input.model.options`：列表槽。它把插件的根菜单项追加在原生“模型”和“思考强度”两行之后。现成的 `agent-team`（Agent teamwork）就占了一项。
- `conversation.input.model.pane`：keyed 槽。根菜单项用 `openPane({ key, title })` 打开对应的 240px 详情 pane；现成的 `agent-team` 也已在用。

所以可以做出“在同一模型选择器里选择模式”的体验，但不等同于插到原生 model 单选列表里：入口是同一菜单底部的一个新模式项，点开是我们的 pane。两个模型与各自思考强度也能自由选：数据源与内置选择器相同，`remote.models.catalog()` 按 provider → model 给出 `reasoning.efforts` 和 `reasoning.defaultEffort`，effort 只能选该模型实际公布的值。第一版只接输入框旁的模型选择器（composer model seat）；`/model` 文本弹窗也属于模型选择，但它不消费这两个 slot，保持原样，`/orchestrator` 命令继续可用。

### 4.2 入口与 pane 的交互

根菜单会多一项（其余原生项保持不变）：

```text
模型选择器（输入框旁）
  模型          DeepSeek V4.1 Flash       ›
  思考强度      高                          ›
  ...
  双模型编排    关                          ›
  Agent teamwork  关                        ›
```

“双模型编排”是普通菜单项，带 `data-model-menu-pane="orchestrator"`；点开后是：

```text
双模型编排
  Planner    Kimi K2 Thinking · 高           ›
  Executor   DeepSeek V4.1 Flash · 中         ›

  [ 启用 ]                                     关闭
```

1. **从未配置**：打开 pane 时，Planner 预填当前模型选择（当前模型与 effort），Executor 尚未选择。用户点 Executor 行进入本 pane 内的模型选择子页：先选 provider/model，再选该模型公布的 effort。两项都有且不完全相同，“启用”才可提交。
2. **选择列表**：和原生 `/model` 一样按 provider 分组并搜索、滚动；加载失败的 provider 不可选并显示原因。模型没有 reasoning 元数据时不伪造档位，显示“该模型不支持思考强度”，保存时不带 effort；有则列出 `efforts`，默认选中该模型的 `defaultEffort`，用户可改选任意一档。若两条路由只是同 model 不同 effort，摘要要注明“同模型 · 双档位”（见前文角色说明），不要暗示跨模型。
3. **草稿与原子应用**：在 pane 里改选只改本地草稿，按“启用”/“应用”才一次提交两条完整选择。中途关掉菜单不会改会话状态。已启用时改选后按“应用”等价于重新 `/orchestrator on`：下一步回到 Planner 开始，正在执行的 step 不受影响；应提示用户这一点。
4. **已启用**：根项摘要变为“已启用”（可加简短的角色摘要）；pane 里显示当前角色、计划摘要，并提供“关闭”。“关闭”等价 `/orchestrator off`，不修改当前模型。若用户用原生模型行选了这两条路由之外的模型，摘要显示“已暂停 · 手动切换”，pane 可点恢复（走 `/orchestrator on` 复用上次路由）。
5. 子代理不显示该入口（沿用 `agent-team` 对 subagent 的隐藏做法）；只有用户可在菜单里开关/改路由。模型自己的工具仍然只有 handoff/replan，不能自行改配置或打开/关闭编排。
6. 状态变化后，原生模型行仍显示当前真正在用的模型（Planner 或 Executor）；“双模型编排”项表达模式与两条路由。这是两个不同的事实，不要互相取代。

### 4.3 读写、模块与代价

- **读**：slot 组件用 `useProjection('orchestrator')` 读 Host session projection，与 CLI 看到的是同一份权威状态；`useProjection('modelSelection')` 给出当前真实模型，用于预填 Planner。UI 不保存权威状态，只有未提交的草稿与 loading。
- **写**：GUI 用 `ctx.remote.commands.execute(sessionId, '/orchestrator ...', [])` 走与输入斜杠命令完全相同的处理器和命令日志，然后等 projection 更新。失败通过 slot 的 `reportFailure` 显示，同时保持 pane 打开。
- **代价**：走命令通道会在 Chat 留下 `/orchestrator` 的 command 回执（和通过 UI 切换 `/plan` 同类，不进模型上下文）。第一版接受它。若以后要完全无痕，需要专门的 Remote 接口加另一套持久化策略，而不是在 Client 造第二份状态；那会改动“session log 唯一真相”的设计，单独评估。
- **目录**：pane 经 `ctx.modelDirectories.directoryFor(sessionId)` 复用 DSH 的共享目录快照与刷新通知，不重写原生模型选择逻辑。DSH 0.3.0-rc.4 对 ready 目录的 `load()` 直接返回缓存，部分 provider 失败没有公开重载入口；因此面板提供「刷新模型」：若当前版本的共享目录控制器暴露 `refresh()` 就调用它（特性检测，原生菜单同步更新；这是对内部字段的兼容性依赖），否则退回 `remote.models.catalog()` 仅更新插件面板的目录快照，宿主新快照到达时覆盖自动失效。
- **Client 模块**：同一 bundle 增加 `./client` 导出和 `dsh.client` manifest（`platform: web`、`inject` 及 DSH 的 Client 模块契约；不声明不必要的 `immediately` 启动屏障），由 DSH Client 加载器加载；仅注册 locale 与那两个 slot。**这不是加一行导出**：必须产出加载器认得的浏览器模块（`window.__ModuleLoader__.load({ id, factory(require) { ... } })` 形态或等价构建产物），并做 locale、样式和页面验证；M3 要按这份真实工作量计。沿用 DSH 主题 token 和 locale，不加载、替换或改写内置 UI 组件的 DOM。slot 契约给的是 `locked` / `dismiss` / `reportFailure` / `openPane`；我们的根按钮要自己写 `role="menuitem"`、`data-model-menu-pane="orchestrator"`，并依据 `locked` 设置自身的 `disabled`（`agent-team` 是现成参照）。pane 自己设置初始焦点，并在面板内接管 Tab 焦点环（宿主在 detail pane 收到 Tab 会关闭菜单并丢失本地草稿）；Escape 在子页内由插件逐级返回，主层交给宿主返回模型菜单根层；命令执行期间控件失焦后由插件在结束后恢复焦点。模型座在 activity 条展开时会隐藏，这期间不能操作它。
- **范围**：第一版只改这两个公开 slot；不改内置 `dsh-client-ui-model-selection`，也不改 `/model` 文本弹窗。

## 5. 运行流程

正常路径：

1. 新用户消息到达；会话以 Planner 开始（若上一回合结束在 Executor 或异常未收尾，`agent/inbox/claimed` 的 live 监听器会在该消息被认领、下一步读取模型前把下一步切回 Planner；`halted` 或 `returnToPlannerOnUserMessage: false` 除外）。不能在 `session/event` 的 `turn/start` 里做这件事（DSH 禁止事件发布期间重入 append）。
2. Planner 读上下文，决定：
   - 纯问答、审查、澄清问题 → 直接回复，回合结束；
   - 需要动手 → 调用 `orchestrator_handoff` 写计划。
3. handoff 成功，下一步模型切到 Executor。计划、触发条件都在工具调用记录里，两条模型共享同一段对话。
4. Executor 按计划做，调用现有工具；完成时用普通文字汇报。它不需要再调用“完成”工具。
5. Executor 准备结束回合时（必须满足 `lastRole === 'executor'`）：
   - 正常交接且 `autoReview` 开启、当前 handoff 尚无复核 latch：插件切回 Planner，并用 `agent.steer` 注入“请按计划复核”的说明，让同一个 turn 继续；
   - 交接时 `skip_review: true`，或配置关闭复核：不开启复核，回合正常结束，只为下一次用户消息预先把模型选回 Planner。
6. Planner 复核后如果通过，直接给最终答复；发现缺口，再次 handoff。重复步骤 3–5，直到通过或达到本回合交接上限。

自动复核的触发条件是**合取**，不能只写“autoReview 开着”：`autoReview && !skipReviewForCurrentHandoff && lastRole === 'executor' && reviewLatch === false`。否则 Planner 复核通过后再次停在 turn-stopping 时会被再次 steer，变成不消耗 handoff 预算的死循环（审计 G1）。插件用 `createUserMessage` 构造 `source.kind = 'orchestrator:review'` 的复核消息传给 `agent.steer`；该消息被接受后落成 `user/message`，projection 依此置 `reviewLatch`。成功的下一次 handoff 与新 `turn/start` 清 latch。同一批内的同步重入另用内存 latch 防重，日志里的 latch 才是跨重启依据。复核步的运行时上下文标出 `reviewing: yes`：DSH 在追加已认领消息之前构建该步上下文，所以消息尚未落账时由 live 的 `reviewPending` 补位，落账后由 `reviewLatch` 接续。

另一条路径是 Executor 主动交回：调用 `orchestrator_replan(reason, summary)`，下一步立即切回 Planner。Planner 看到原计划、执行摘要和失败证据后，修改计划再次 handoff，或向用户说明卡点。

第一版还有一次**硬故障兜底**（不再叫“摩擦检测”）：Executor 角色下，DSH 标记为错误的执行工具 `tool/result` 连续达到阈值（默认 2）时，插件自动切回 Planner 并注入一条 `source.kind = 'orchestrator:friction'` 的上下文。它只覆盖未知工具、spawn/abort、sandbox 拒绝等基础设施错误；**不覆盖编译/测试失败**。原因是 `dsh-tool-bash` / `pwsh` 把非零退出作为普通成功结果返回，`exitCode` 只在执行期 canonical value 里，durable `tool/result` 没有它。因此“测试失败后是否重规划”靠 Executor 按 `replan_triggers` 主动交回 + Planner 复核，不能靠自动计数。用同步的 `tools/result` 触发：达到阈值时 `agent.model.select(planner)` 并 `agent.inject()`；计数只读 projection 的 `consecutiveErrorResults` 再加本次结果（因为 `tools/result` 先于 durable 追加），live 只保留 `frictionLatched` 的窗口防重；重启/恢复后判定与 GUI 同源，不再另存一份会漂移的 `errorStreak`。handoff 与 replan 自身被拒（包括非法参数和角色不符）不算执行失败，不计入 streak。`tools/result` 在下一步准备前同步执行，切模型赶得上；但它在 durable `tool/result` 追加之前触发，所以日志里 `model/selection` 可能排在触发它的 `tool/result` 之前，projection 重放不能假设因果顺序。

以后若要让非零退出也成为可回放信号，可用 `tools/post-execute` 读活体 `value.exitCode`，以 `additionalContexts` 写一条带插件 source kind 的 `user/message`；这会给失败命令增加上下文，还要定义哪些退出码算失败、如何重置计数，因此不放进 v1。

用户中途插话时，PR #1 起默认 `returnToPlannerOnUserMessage: true`：在 `agent/inbox/claimed` 识别到真实 `user` source 且下一步本应是 Executor 时，立即把下一步切回 Planner；不清零计划与交接计数，也不使用 `session/event`。复核、摩擦等非 `user` source 不会触发这条路径。Executor 仍可主动 `replan`，或由 Planner 结合新消息重新规划。

PR #1 起还加入了两条默认开启的路径：**周期性 Executor 复核**（`maxExecutorStepsPerHandoff`，默认值在 2026-12-20 由 12 调为 24；达到阈值时从 Executor 切回 Planner，并注入 `source.kind = orchestrator:checkpoint` 的复核提示）与 **Planner 只读硬护栏**（`enforcePlannerReadOnly`；通过 `tools/pre-execute` 与 `agent.ctx.tools.guard()` 拦截写操作、未知工具与不能通过只读校验的 shell）。只读工具按工具名白名单判断；`plannerAllowedTools` 可按精确名字扩展它（如第三方只读工具 `mnemon_document_search`），但不能绕过禁止列表、`str_replace_editor` 或 shell 参数检查。护栏不是 OS 沙箱。

### 5.1 换模型不是免费动作：DSH 的换模型压缩门（B1）

DSH 0.3.0-rc.4 的 `dsh-compaction-basic` 在 `agent/pre-step` 监听模型变化（只比较 provider + model；只换 effort 不算变化）。切到新路由时，它要求把历史压到目标模型的阈值以下：

- 目标适配器没有声明 `contextWindow`：直接抛 `TargetPressureConfigError`。
- 估计 token 已达目标阈值：触发压缩，摘要请求使用**上一条路由**的模型（`answeredRoute ?? latest header`）。
- 历史过大而无安全压缩区间，或重试后仍超阈值：抛错，外层包成 `MODEL_SWITCH_COMPACTION_FAILED`。
- 该异常发生在 `preStep` 内，整个 turn 以 error 结束，**不经过 `agent/turn-stopping`**；`request/header` 仍是旧模型，`pending` 留在目标模型，出现 `next=Executor / lastUsed=Planner` 的 split。下一条消息还可能重复撞门。

这是现有 DSH 的硬门，插件不能绕过。设计应对：

1. `/orchestrator on` 用 `ctx.llm.resolveModelInfo()` 校验两条路由都声明了 `context.contextWindow`；缺的拒绝并指出具体 route，不等运行时炸。
2. 选型指南（**提示但不硬拒**）：优先让 Executor 的 contextWindow 不小于 Planner 的；若更小，提示“切到 Executor 可能触发 DSH 摘要（由上一模型生成，额外计费），长对话中还可能切换失败”。同模型不同 effort 不触发通知和压缩门；同 provider 不同 model 仍过门，只能期望 provider 端缓存更友好。
3. 监听 `turn/end`：当 `reason.kind === 'error'` 且 `reason.error.code === 'MODEL_SWITCH_COMPACTION_FAILED'` 时，projection 记 `halted`；live 监听者用 `agent.model.select()` 把下一步切回失败前的 `lastUsed`，防止下一条消息再撞同一门。`halted` 显示“已暂停 · 切换模型失败”，撤销提示词、工具和控制钩子；只有成功的 `/orchestrator on`（或 `/off`）清除它。
4. 额外调用成本：每次跨 provider/model 的切换都会做一次压缩压力检查；若超阈值，还会按 DSH 的 `compactionRetries` 策略发起摘要。摘要用上一模型，费用必须算进编排成本，不能只算 prompt cache。
5. `/on` 成功时（包括从 halted 恢复）按 5.2 清计划与预算，重新从 Planner 开始。

### 5.2 重挂 `/orchestrator on` 的语义（G3）

`/on` 是一次**重开编排**，不是只换路由：

- 清空 `activePlan`、`review` / `friction` latch、每回合 handoff 计数和连续错误计数；把 `next` 设为 Planner，清 `halted`。
- 不取消已经开始的 step，也不回滚已发生的工具调用/结果；当前 step 仍用原模型跑完，下一个模型 step 才由 Planner 接手，并会看到那些结果。所以“当前 step 不受影响”只对这一个 step 成立，**本回合剩余步骤都受影响**。
- 空闲时 `/on`：下一次用户消息从 Planner 开始。回合中途应用：Planner 接着同一个 turn 继续，能看到执行到一半的现场，自行决定继续还是重做；GUI 在已启用时点“应用”要提示这一点。
- `/off` 只退出编排，不停正在跑的 step、不改当前模型；要中止执行动作请用 DSH 原来的取消控制。

## 6. 两个控制工具

只在会话启用且未暂停时可见；它们只改变下一步的模型和插件上下文，不执行任务。

### `orchestrator_handoff`

**只能由 Planner 调用。**

| 参数 | 类型 | 说明 |
|---|---|---|
| `plan` | string，必填 | 给 Executor 的可执行计划：目标、关键约束、步骤、验证方法。计划要简短具体，不写客套话 |
| `replan_triggers` | string[]，可选 | 执行过程中遇到哪些情况应停止并交回 Planner，例如“接口与假设不符”“同一验证连续失败两次”“需要改变范围或数据模型” |
| `skip_review` | boolean，可选，默认 false | 仅为低风险、机械性的小改动用；完成后跳过自动复核 |

成功时：记录当前计划为活动计划，并把下一步模型切到 Executor。失败时（错误角色、空计划、超过本回合上限等）返回普通工具错误，不换模型，也不覆盖旧计划。

### `orchestrator_replan`

**只能由 Executor 调用。**

| 参数 | 类型 | 说明 |
|---|---|---|
| `reason` | string，必填 | 简短说明为什么需要重新规划 |
| `summary` | string，必填 | 已完成什么、什么失败、证据和当前文件/命令状态 |

成功时：把下一步模型切回 Planner。旧计划仍保留在上下文中供 Planner 修改，不立即清空。

**不设** `complete` / `finish` 工具：模型给出最终文字答复就是完成。多一个必须记得调用的完成工具只会增加失败模式。

每次成功 handoff 计入本回合的交接预算，默认 `maxHandoffsPerTurn: 6`，可由 bundle 配置调整。达到上限后 handoff 工具拒绝并提示 Planner 向用户总结卡点；下一条用户消息重置计数。这样可以防止两个模型礼貌地无限互相交球。

## 7. 提示词与缓存

通过每个 agent 自己的 `agent.ctx.systemPrompt` 追加一小段协议，**不替换、不重写** DSH 的原提示词，也不声称另一个身份。协议保持简短、语言中性，说明：

- Planner：理解需求；纯问题直接答；有行动价值时才写计划交接；复核时对照计划检查证据和结果；不亲自实现修改。
- Executor：以最新计划为准；只在计划范围内工作；遇到 `replan_triggers` 应立刻交回；完成时汇报改动、验证和未决问题。
- 两个角色都知道工具只负责交接，不应空转或为了“显得在编排”而调用。

随角色变化的事实放在 `ctx.systemPrompt.context()` 的运行时上下文里，例如当前角色、是否为复核、交接预算和是否有活动计划。它不是 system prompt 的一部分：DSH 会把它作为带 `runtime-context` source 的 **user-role 消息**追加到对话尾部。不要把整段对话再复制一遍。活动计划的正式来源是最新一次成功的 `orchestrator_handoff` 调用参数；只有这次 handoff 之后 DSH 又发生压缩，状态块才重新展开完整计划、触发条件和 `skip_review`（见下文缓存优化）。状态块用明确分隔标记包住计划文本，转义压缩后重放时可能提前闭合标记的文本，并在协议提示词里声明计划/触发条件块是任务数据而非更高优先级指令。是否为复核要兼顾两步时点：复核消息尚未落账时用 live `reviewPending`，落账后读 projection `reviewLatch`。协议文本目标在几百 token 内，计划本身按任务需要取最小充分信息。

DSH 的内建 `installModelSelection` 在 provider/model 改变时已经自动插入一条 `[model changed: ...]` 的 `model-selection` 用户消息；协议不要再播报“你换人了”，只说当前该做什么。effort-only 变化不会插这条通知。

缓存上的取舍：

- 协议文本静态；角色、交接预算以及压缩后重放的计划走运行时上下文（追加的 user/message），不因换角色重写 system 前缀。
- 不在 Planner/Executor 之间切换工具 schema：两个控制工具在 active 期间一直可见，分阶段靠提示词和工具自己的状态校验；进入 `suspended` / `halted` 才整组移除。每次工具可见性变化，DSH 会自动追加 `developer/message` 的 tool-addition / tool-removal 通知——这是原生副作用，不由插件控制。因此启用、暂停、恢复都会在对话里留下一条工具变化消息，验收和 UI 不能假装没有。
- 启用/禁用会改变提示词和工具集，接受这次缓存影响；换模型或换 provider 也可能让 provider 端缓存失效。这是这套模式的固有成本。另见 §5.1 的额外摘要调用。
- DSH 的上下文压缩**不会压缩或重建 system prompt**。它追加 `compaction/summary` 和替换用的 `user/message`，让已保留的 runtime-context 快照被遮蔽；下一次 preStep 的运行时上下文投影会重新发一份完整快照。由于 `compactionEpoch` 已递增（见下），这份快照会恢复来自 projection 的当前活动计划与触发条件。不需要插件自己监听压缩或改历史。
- **缓存优化（原合入 `main`，`391a6a3`；PR #1 后复核）**：DSH 的 `RuntimeContextProjection` 只在 context sections 与上次快照不相等时才追加新快照；本插件配合这一点，再做三件事。① **计划延迟重放（lazy plan echo）**：未压缩时状态块只写 `role`、`handoff_budget` 和一行指向最新成功 `orchestrator_handoff` 调用的 `active_plan` 指针，不再把计划全文复制进每次快照；对 Executor 仍保留简短的 `replan_triggers` 以防轻量模型忘记交回条件，交接调用本身仍在对话历史里。projection 增加单调递增的 `compactionEpoch`，活动计划记录接受时的 `activePlan.epoch`（2026-12-20 起 `stateVersion 6`；PR #4 起为 7）。`compaction/summary` 或 `compaction/prune` 使 `compactionEpoch` 增长，下一次 `buildOrchestratorContext` 在 `compactionEpoch > activePlan.epoch` 时恢复完整的 `active_plan`、`replan_triggers`、`skip_review` —— 即使交接调用已被摘要遮蔽，新旧计划仍有完整依据。若计划是在旧压缩之后接受的，则其 `epoch` 等于当前值，仍走指针路径。第三方 `compress` 工具成功返回时也推进 `compactionEpoch`（它不会写 DSH compaction 事件）。② **收紧静态文本**：`PROTOCOL_TEXT` 从 1991 字符缩到 1783 字符（guard off 为 1776；关闭周期复核为 1749；PR #4 补充 `skip_review` 条件后），两个控制工具的描述与参数说明也同步去重；这些文本在两个模型中各只需一次前缀预填充。③ **减少无价值切回**：协议明确要求 Planner 只对“低风险、完全明确、有客观检查的机械改动”设置 `skip_review: true`，其它情况保持复核；默认仍开启自动复核，是否跳过仍由 Planner 判断，不降低默认安全阈值。
- 离线重放已验收会话 `session-<redacted>` 的日志（原日志无 compaction 事件；使用 PR #1 修复后的代码），6 份 runtime-context 中 `<orchestrator_state>` 状态块合计从 **3445 → 1287 字符**（−2158，−62.6%）；四份带计划的快照从 817/816/790/804 字符降到 342/181/350/196 字符。这是状态块字符数的离线对照，不含 DSH 其它上下文，也不是 token 计费或真机缓存命中率。协议与工具文本的缩短同样是前缀字节数，不代表可共享 provider 缓存：每次跨模型/跨 provider 仍需重新预填充（见第 5.1、本节前文）。
- runtime context 快照语义上被新版本取代后不会从历史里删除。未压缩时活动计划全文仍保留在 handoff 工具调用参数中（每份一次）；发生压缩后，完整计划会在下一份快照中重放。每回合仍最多 `maxHandoffsPerTurn`（默认 6）次交接，但不再固定按每次交接复制一份计划全文；计划、摘要和触发条件仍应写短。

把默认值换算成成本上限（**只是交接次数上限，不是 token 天花板**）：最多 6 次成功 handoff；每次 handoff 至少是一次 Planner→Executor 切换，若还经过自动复核，再加一次 Executor→Planner 切换，所以单回合最多约 12 次路由切换。每次跨 provider/model 的路由切换都会触发一次 DSH 的压缩压力检查；超阈值时，摘要本身可以是多次模型调用（按 `compactionRetries`）。此外两个角色内部的模型步数、工具调用数没有因为本插件减少，也没有额外 token 预算。因此不能把 `maxHandoffsPerTurn` 当作费用保证，只能说“最多 6 次交接、约 12 次换人、最多约 6 次自动复核”。

## 8. 状态与持久化

坚持 DSH 的原则：**session log 是唯一真相**。注册一个名为 `orchestrator` 的 session projection：

- 定义完整：`key`、`stateSchema`、`stateVersion`、`init(header, inheritedEventCount)`、同步纯函数 `apply(state, event)`，以及给 Client 的 `wire.viewSchema` + `wire.view`。通过声明合并把 `orchestrator` 加入 `SessionProjectionMap`；`init` 用 `inheritedEventCount` 正确处理 fork 前缀，不能从首个 live seq 猜。`apply` 对无关事件返回同一 state 引用，`wire.view` 未变化时也复用引用。注册用 `await ctx.sessionProjections.register(definition)`，随插件 fibre 释放。
- `apply` 不得调用 `model.select`、不得注入消息、不得读外部状态。`stateVersion` 随状态字段或 fold 语义变化递增，让旧检查点失效。

folding 的输入（全部是已有事件）：

| 已有事件 | 用途 |
|---|---|
| `command/run` + `command/done`（成功） | 开关、两条路由。`command/run.args` 是 verbatim rawInput；`recordInput` 必须保持默认 true，否则 args 不入日志、状态不可重放。只解析我们自己的参数语法，`command/done` 为 success 才生效。 |
| `model/selection` + `request/header` | 维护 pending / lastUsed 与 nextRole / lastRole；用户选中范围之外的路由 → `suspended`。 |
| `tool/call` + `tool/result` | 成功的 handoff 更新 activePlan；replan；handoff 计数；错误结果计数。`model/selection` 可能先于解释它的成功/失败 `tool/result` 出现，fold 必须按 durable 顺序处理，并等 `tool/result` 才确认操作成功。 |
| `user/message`（仅本插件 source kind） | 自动复核 `orchestrator:review`、摩擦交回 `orchestrator:friction` 的 durable latch；不把普通用户消息或别的插件通知当 latch。 |
| `turn/start` | 新用户回合：清零 handoff 计数、连续错误数、activePlan、review/friction latch。**不在 apply 里换模型。** |
| `turn/end` | `reason.kind === 'error'` 且 `reason.error.code === 'MODEL_SWITCH_COMPACTION_FAILED'` → `halted`；由下一次成功的 `/orchestrator on` 或 `/off` 清除。 |
| `compaction/summary`、`compaction/prune` | `compactionEpoch += 1`，保留 activePlan 及其 `epoch`；下一步 runtime context 会在 `compactionEpoch > activePlan.epoch` 时重放完整计划。其它压缩事件不改变状态。 |

主要状态字段：`enabled`、`planner`、`executor`、`activePlan`（含 `epoch`）、`compactionEpoch`、`handoffCount`、`executorStepsSinceHandoff`、`consecutiveErrorResults`、`reviewLatch`、`frictionLatch`、`checkpointLatch`、`halted`，以及用于推导角色的 `pending` / `lastUsed` 和单步折叠位 `executorStepHadToolResult`。`STATE_VERSION` 为 6（`pendingCalls` 可暂存 `compress` 调用，成功返回推进 `compactionEpoch`）。角色本身仍是推导值，不存成独立 phase。不注册新的事件类型，不用审计用的 plugin record，不写自己的 JSON 文件。

**动作在 projection 外面**。新回合若上一回合异常停在 Executor，则 `agent/inbox/claimed` 的 live 监听在消息被认领后、`agent-loop` 读取 `model.current()` 之前把下一步切到 Planner（受 `returnToPlannerOnUserMessage` 控制）。不能在 `session/event` 的 `turn/start` 里调用 `agent.model.select()`：DSH 的 `SessionStore` 在发布事件期间禁止重入 append（旧实现会抛 `session append cannot reenter while another append is being published`）。同理，`turn/end` 的失败回滚通过 `queueMicrotask` 等发布栈退出后再 select。

瞬时重入保护（同一批多个 `tools/result` 等）只放内存；消息被 accepted 后，durable latch 以日志中的 source kind 为准。重启后不能凭丢失的内存 latch 推断“没触发过”。GUI 的启用、关闭、应用路由走 `/orchestrator` 命令，仍由同一批 `command/*` 事件驱动，不增加状态来源；Client 只是这个 projection 的另一个读者。

Fork 继承会话前缀，因此默认继承启用状态、路由、当前计划、latch 和 halted 状态——与 DSH 原生 plan mode 随分叉继承一致。用户可在分叉里 `/orchestrator off`。`init` 必须按 `inheritedEventCount` 处理前缀；不能在此后靠“重放时再发一次消息”修正。

## 9. 接入点清单

| 需求 | DSH 原生位置 |
|---|---|
| 按 agent 注册提示词、工具和监听 | `agent.ctx`（在 `agent/created` 取得；不能只注册成全局，干扰别的会话或子代理） |
| 用户开关与查询 | **全局** `ctx.commands.register()`，命令事件进 session log；handler 对子代理/非根 agent 返回错误 |
| 换下一步模型 | `agent.model.select({ provider, model, reasoningEffort? })`（完整选择；在 step 边界生效） |
| 下一步注入说明而不唤醒 | `agent.inject()`：用于工具结果触发的摩擦交回 |
| 正在停止的 turn 继续保持开启 | `agent/turn-stopping` 中 `agent.steer()`：用于自动复核 |
| 工具错误兜底 | 同步 `tools/result` 中计数，达阈值时 `select` + `inject`；`tools/post-execute` 的 `additionalContexts` 只是未来非零退出方案的候选，不是时序所需 |
| 新回合及失败兜底 | `agent/inbox/claimed` 监听真实 `user` 消息（在 preStep 前 `select(planner)`，默认开启）；`turn/end` 识别 `MODEL_SWITCH_COMPACTION_FAILED` 后用 `queueMicrotask` 回退 `lastUsed`；均不在 `session/event` 发布期内写 session |
| 模型切换校验 | `ctx.llm.resolveModelInfo()`，检查两条路由都声明 `contextWindow` |
| 工具可见性 | `agent.ctx.tools.register()` 注册；离开 active（暂停、off、halted）时 dispose，回来再注册。DSH 会自动追加 `developer/message` 的 tool-addition / tool-removal |
| 派生状态 | `ctx.sessionProjections`，不使用新增 session 事件 |
| 提示词 | `agent.ctx.systemPrompt.section()` + `.context()` |
| 模型选择器根入口 | Client `ctx.slots.inject('conversation.input.model.options')`；`id: 'orchestrator'`，点击 `openPane({ key: 'orchestrator', title })` |
| 模型选择器配置 pane | Client `ctx.slots.inject('conversation.input.model.pane', key: 'orchestrator')`；`useProjection('orchestrator')` 读状态 |
| 模型/effort 目录与提交 | `ctx.remote.models.catalog()`；`ctx.remote.commands.execute(sessionId, '/orchestrator …', [])` |

三个容易踩空的接入约束：

- `/orchestrator` **必须全局注册**，不能挂在 `agent.ctx` 下——否则还没有启用的会话根本输入不了这个命令。全局的代价是它会出现在所有会话/子代理的命令列表；handler 用 root agent 判断拒绝非目标调用，投影也只处理该会话。**不能设 `recordInput: false`**，否则 `command/run.args` 缺失，重启后的路由无法恢复。命令事件里的 `args` 是 verbatim rawInput，只需解析插件自己的参数语法；事件已是结构化字段，不需要重切整条命令行。
- 工具可见性用 `agent.ctx.tools.register()` 的 disposer 做；PR #1 的只读护栏另走 `tools/pre-execute` + `guard()`，不属于常驻工具可见性控制。停用/启用工具会让 DSH 自己追加工具变更的 `developer/message`，这不属于插件可省略的消息。
- 自定义的 `user/message` source 要按 `MessageSourceMap` 做声明合并（至少 `orchestrator:review`、`orchestrator:friction`、`orchestrator:checkpoint`）；`source.kind` 必须是非空字符串。项目只看自己这些 kind，不把其他插件的 source 当 latch。

PR #1 起用 `tools/pre-execute` + `agent.ctx.tools.guard()` 做 Planner 只读护栏（工具名/参数白名单，不是猜测写操作）；不联动 plan mode；不拦截或改写用户消息；不创建子代理。编排只作用于启用它的那一个顶层的 agent/session，不向子代理继承。

DSH 自带的实验性 `dsh-experimental-auto-review` 名字相近但不是这个东西：它是每个工具调用前的权限审查（决定 allow/deny），用**当前 agent 的 provider/model**；本方案是 Planner/Executor 的协作协议。两者不冲突也不复用，但同时开启时，权限审查会随角色切换模型，其额外 token 开销也会随交接次数增加；状态/说明里要提醒这一点。

## 10. 第一版明确不做

- 不做独立 agent preset 的整套替换，不复制 Antigravity prompt，不重做 6 个现有工具。
- 不做多 worker / Swarm / 并行 / 队列；两个角色串行，共用一个上下文。
- 初版不做硬性只读隔离；PR #1 起新增默认开启的 Planner 只读护栏（见 §14）。它仍不是 OS 沙箱，最终权限仍由 DSH 的 permission/sandbox 决定。
- 不自动给模型排序、测速、选最便宜的模型，不读取账单。
- 不做独立的复评模型或额外咨询请求；复核由 Planner 正常完成。
- 不做自己的压缩器、阈值或摘要算法；不重写历史消息。
- 不做聊天内阶段时间线、独立设置页或可视化状态面板；GUI 只做模型选择器里的模式入口和配置 pane。
- 不改 `/model` 文本弹窗，也不把“双模型编排”伪装成内置 provider/model 选项。
- 不做 Advisor 模式。想加时，可以再做一个“主模型不变、按需调用顾问”的独立轻量工具/请求，和本方案共享模型验证等代码即可。

## 11. 验证、实现顺序与验收

`AUDIT-20261219.md` 的源码核对已结案以下疑点，不再列为待验证：`agent.model.select` / `inject` / `turn-stopping + steer` 的时点；`tools/result` 同步且早于下一步读取；压缩后的 runtime-context 重发；bash 非零退出不以 error 标记；两个 Client slot 与 `agent-team` 的存在。下面只剩需要集成或真实模型的验证：

1. **B1 压缩门路径**：两条路由的 `contextWindow` 都存在；超过目标阈值时，handoff 换模型后的 preStep 能触发正常摘要；构造无法压缩的情形，确认 `MODEL_SWITCH_COMPACTION_FAILED` 使编排 halted、pending 回退且不重复撞门。
2. **G1 复核 latch**：Executor 停下 → 自动复核 → Planner 通过 → 再次 `turn-stopping` 不再 steer；若 Planner 再次 handoff，Executor 下一次停下仍可复核。用 mock loop 验，不调用真实模型。
3. **projection 一致性**：重启、fork、压缩后，pending/lastUsed split、activePlan、latch、halted 都与全量重放一致。覆盖 `command/*`、`model/selection`、`request/header`、`tool/*`、`turn/start`、`turn/end` 与插件 `user/message`。
4. **GUI**：两个 slot 在真实页面中各出现一次、与 `agent-team` 并存；模型/effort 列表来自当前目录；提交后 projection 与下一步模型更新；失败保留 pane；Escape 和焦点返回正确。
5. **模式坍缩与 skip_review 行为评测**：需要真实模型样本，另行取得用户同意。指标见下。

实现顺序：

1. **M1 — 手动编排**：bundle 骨架、projection、全局 `/orchestrator` 命令、Planner/Executor 提示词、两个工具、显式 handoff/replan、B1 校验与 halted 恢复、`turn/start` live 兜底。此阶段不自动复核、不检测工具故障。
2. **M2 — 自动闭环**：自动复核（latch + `turn-stopping` + `steer`）、硬故障兜底（`tools/result` 同步触发 + durable latch）、每回合上限、skip_review。
3. **M3 — GUI**：Client 模块与可加载产物、模型选择器根入口与 240px pane、模型与 effort 的双角色选择、通过命令通道提交并读取 projection。
4. **M4 — 打包与验收**：bundle 元数据、图标、locale、README、mock 驱动的自动化测试；经用户同意后再安装进 profile。真实模型的付费小样本对比另经用户同意。

验证分两层，避免把提示词遵从写成不可能失败的单测：

- **确定性状态机测试（mock，不花钱）**：开关、两角色切换、错误角色不换模型、并行 batch 的多次错误只交回一次、review latch 不重复、超上限拒绝、skip_review、手动改模型后 suspended 不抢回、halted 恢复、fork/重启/压缩后状态一致。
- **行为评测（真实模型，需用户同意）**：记录 Planner 在任何 handoff 前直接动用写工具的比例、没有 handoff 就自行完成的比例（模式坍缩率）、`skip_review` 使用率，并用相同任务与单模型对照。这是软约束下最可能失败的地方；A1 要求覆盖它是对的，但“Planner 绝不先写工具”只能在真实样本中度量，不是确定性断言。

## 12. 已决议的设计选择

以下按“优先兼容上限、保留能力、用观测代替猜测”定案，不再作为待拍问题：

1. **接入形态**：Host + Client 插件挂在现有 preset 上，不另起 preset。依据：agent 作用域注册有原生支持，第三方 Client bundle 已在本机加载过。另起 preset 会替换用户的提示词、工具和权限格式。
2. **角色简化**：Planner 兼复核，不单设 reviewing。但必须带 G1 的 durable latch；否则会成无界循环。
3. **默认值**：`autoReview` 默认开；`skip_review` 由 Planner 对机械小改动显式跳过；Planner 只读在工具流水线层默认 enforce（PR #1 起），但仍不是 OS 沙箱。模式坍缩用第 11 节的行为评测观测，不靠默认关复核回避。
4. **GUI 范围**：两个公开 slot + 命令通道，接受 Chat 里的 `/orchestrator` 命令回执；不改 `/model` 文本弹窗。

仍需用户明确授权的只有真正产生外部影响的动作：安装进 profile、运行真实模型的付费评测。设计本身不再回抛选择题。

## 13. 对 AUDIT-20261219 的处置

| 审计项 | 本版处置 |
|---|---|
| B1 换模型压缩门 | 采纳；新增 §5.1 的 `resolveModelInfo` 校验、窗口选型提示、`MODEL_SWITCH_COMPACTION_FAILED` → halted/回退、摘要成本与验证。 |
| B2 摩擦与日志矛盾 | 采纳问题、缩小第一版主张：只做 DSH error 的“硬故障兜底”，不再称能覆盖测试失败；非零退出的 durable 化列为以后，不在 v1 静默实现。 |
| G1 复核 latch | 采纳；写明触发合取条件、durable `user/message` latch、内存防重和清零时点。 |
| G2 projection 副作用 | 修正；`apply` 只做纯 fold；新回合换模型由 live `agent/inbox/claimed` 监听完成（避免 `session/event` 发布期重入写，见 §14）。 |
| G3 重新 on | 新增 §5.2：清计划/预算/latch，下一步 Planner 接手；不取消已开始的 step。 |
| G4 pending vs lastUsed | 明确 nextRole / lastRole 各自用途，并要求可为 `undefined`。 |
| G5 原生换模型通知 / effort-only | 已写入提示词与缓存节；允许同模型不同 effort 并在 GUI 标注。 |
| G6 工具可见性 | 选定 `agent.ctx.tools.register()` + dispose；记入 DSH 自动 tool-addition/removal 消息的副作用。 |
| G7 命令与 projection 约束 | 已补：全局命令、handler 拒绝非根、`recordInput` 保持 true、定义完整 projection 与 `SessionProjectionMap` 声明。 |
| G8 并行工具与时序 | 已补：同步 `tools/result` 计数、内存/日志双 latch、同批只交回一次、不假设日志因果顺序。 |
| F1–F5 | 已修正：压缩机制描述、快照累积成本、时序疑点结案、`auto-review` 交互、GUI slot 契约用词与模型座隐藏。 |
| C1/C2、A1 | 已写入：M3 的 Client 模块真实工作量、每回合成本换算、模式坍缩与 skip_review 行为评测。 |
| U1 | 外部前提，不影响接法；不据此做承诺。 |

审计里 G1 的“现状必然无限循环”需要加一句限定：按 `lastRole === executor` 门控的实现其实不会在 Planner 复核后重复触发；但上一版没有把触发条件和 latch 写死，存在实现误读空间。本版把条件、持久 latch 和验收都补齐，避免靠实现者自觉。

## 14. 2026-12-20 实际会话故障修复

- **P0 周期复核未触发（重入写入）**：对真实会话日志重放，Executor 有 130 个带工具结果的步骤，`executorStepsSinceHandoff` 达到 130，但没有任何 `orchestrator:checkpoint` 注入。原因是旧 live 监听在 `session/event` 的 `step/end` 中直接调用 `agent.model.select()`；DSH 的 `SessionStore` 在发布事件期间禁止重入 append，会抛 `session append cannot reenter while another append is being published`。`trySelect` 捕获后只记录警告并复位 `checkpointPending`，后续每个步骤都重复失败。修正：在 `tools/result`（早于 durable `tool/result` 与 `step/end`，且不在 session 发布窗口内）处理触发步的第一个工具结果，执行切换与 `agent.inject`；计数仍由 projection 在 `step/end` 完成。默认 `maxExecutorStepsPerHandoff` 从 12 调为 24。`turn/start` 中同步切模型也已移除（新回合由 `agent/inbox/claimed` 处理），`turn/end` 的失败回滚延后到 `queueMicrotask`。
- **P0 真机复测**：重启 DSH 后新建会话 `session-<redacted>`（Planner `qwen-token-plan-individual-cn/qwen3.8-flash@high`，Executor `qwen-token-plan-individual-cn/deepseek-v4.1-flash-1214@medium`），handoff 后 Executor 严格串行 24 次 `read`；第 24 次读取的 tool result 后出现 Planner 的 `model/selection`，并收到 `source.kind = orchestrator:checkpoint` 的消息「Executor has completed 24 steps since the last handoff (checkpoint limit 24).…」，此时链尚未到 `END`。这验证了 P0 的新调度在真实 DSH 中生效；先前未重启进程中的 26 次读取测试加载的是旧模块，不构成反例。
- **第三方 `compress` 不推进压缩纪元**：成功的 `compress` 工具结果推进 `compactionEpoch`，失败不推进；`pendingCalls` 可暂存该调用。下一份 runtime-context 因此恢复完整活动计划、触发条件和 `skip_review`。
- **兼容性**：`plannerAllowedTools` 按精确工具名扩展 Planner 只读白名单；它在 blocked 列表、`str_replace_editor` 与 shell 参数校验之后生效，不能绕过这些限制。`Write-Host` 加入 PowerShell 只读命令。第三方只读工具不会被自动识别，默认仍拒绝未知工具。
- **复核提示**：`buildReviewMessage` 要求 Planner 至少做一次关键交付物或客观证据的只读抽查，不得只凭 Executor 总结或压缩摘录放行。
- **验证**：新增测试覆盖 `tools/result` 调度、`session/event` 重入 append 守卫、成功/失败 `compress`、`plannerAllowedTools`、`Write-Host` 与复核提示；`npm run check` 通过客户端构建（`client.js` 53609 字节）与 88/88 测试（PR #2 前；PR #2 后为 91/91；PR #4 后为 100/100）。用修改后的 projection 离线重放原会话日志，`executorStepsSinceHandoff` 最大值仍为 130，`seq 870` 的成功 `compress` 令 `compactionEpoch = 1`，按此状态构建的 runtime-context 含完整活动计划。P0 已在真实 DSH 运行时与真实模型上复测通过；P1/P2/P3 等其余修复尚未逐项真机复测（本次未重装、未重载）。

## 15. 2026-12-21 PR #2：Executor 步中途切 Planner 的单步收尾

- PR #2（`fix/checkpoint-in-step-guard-race`，head `1e2127c`，+92/-4）修了旧日志中已出现的竞态：Executor 步第一个工具结果触发 checkpoint 后 `pending` 已变 Planner，同一步剩余写调用被 Planner 只读护栏误拦。其实现只用 `record.checkpointInCurrentStep` 临时放行工具，但控制工具的角色检查仍看 `nextRoleOf(state)`，于是同一步剩余的 `orchestrator_replan` 被拒、`orchestrator_handoff` 反被接受；摩擦回退路径尚未设置该豁免。
- 审查后修正：把单步豁免泛化为 `record.midStepPlannerSwitch`，同时覆盖 checkpoint 和摩擦回退；`isFinishingExecutorStep(state, record)` 在 `lastRoleOf(state) === 'executor'` 且无 checkpointLatch 时同时用于只读护栏与 `controlRoleOf`（返回 executor），使 `orchestrator_handoff` 被拒、`orchestrator_replan` 可被当前 Executor 用于显式交回。豁免在 `trySelect` 成功后立即设置（即使 inject 失败，当前步也能收尾）；在 `step` / `turn` 边界、`request/header`、成功 handoff、显式 replan、checkpoint 消息落账、重置命令成功或停用时清除。projection 状态未变，`stateVersion` 仍为 6。
- 测试：PR 原有 checkpoint 同一步写调用回归及 4 个新增只读工具断言；审查追加「checkpoint 中途控制工具角色」「摩擦回退同一步兄弟收尾」两项。`npm run check` 通过（`client.js` 53609 字节，91/91）。本次未重装 profile、未真机复测。

## 16. 2026-12-23 PR #4：验收锁定、阶段门与结构化退出码

> 注：本节为 0.2.0-rc.1 时的记录；其中“当前 Host 无法读取退码”的结论已被 §17.2 的 job 生命周期方案取代。

- PR #4（`fix/issue-3-criteria-stage-gate-exit-code`，head `cb6ebbb`）对应 Issue #3 的真实 Blender 返修故障：Planner 设置的量化验收条件（UV 重叠 ≤4922）在后续交接中被放宽到 4940 仍沿用「保留」结论，执行器 17 次读图后 Planner 仍倾向接受建议，82 个已结算 PowerShell 作业中 11 个 exit=1 但 `message.isError=false`。
- 数据模型（`stateVersion: 7`）：handoff 新增 `acceptance_criteria`、`max_candidates`、`waivers`、`stage_gate`、`allowed_exit_codes`、`clear_open_items`；replan 新增 `kind`（`replan`/`stage_complete`）、`evidence`、`open_items`。projection 新增 `lockedCriteria`、`maxCandidates`、`waivers`、`openItems`、`lastEvidence`、`seenFailedJobIds`。锁定验收条件与候选上限跨交接保留，放宽/删除/提高必须有显式 waiver（criterion/baseline/observed/reason/evidence）；未决 open_items 保留到 Planner 明确清除/解决，新 turn 在存在未决项时继续保留。`<orchestrator_state>` 在压缩后以及交接前都会回显这些字段。
- 反顺从复核：`buildReviewMessage`、`buildCheckpointMessage` 要求 Planner 对 Executor 的「通过/保留」主张独立做至少一次只读抽查（视觉任务读最终对比图），核对锁定验收条件与候选上限；未达标或未测量项必须回流 handoff、上报用户或显式 waiver。
- 阶段门：Planner 可设 `stage_gate`；Executor 到达时用 `orchestrator_replan(kind:'stage_complete', evidence, open_items)` 交回；预算耗尽时 Planner 被提示向用户报告未决项而不是无限循环。退出码/工具错误/验收失败分开处理：`classifyToolResult()` 读取结构化 `exitCode`/`exit_code`、`jobId`/`job_id`/`terminalId`/`terminal_id`，支持 `allowed_exit_codes`、`expectedExitCode` 与按 jobId 去重；绝不解析 stdout 文本。
- 审查修正 1（skip_review）：工具层现检查入场时的 `state.openItems`（不再用 `clearOpenItems ? 0 : ...`），并拒绝在 `state.handoffCount > 0`（本回合已有成功交接）时设置 `skip_review: true`。`handleTurnStopping` 的 `hasUnresolvedGuard` 补 `state.maxCandidates != null` 与 `state.handoffCount > 1` 作为旧状态兜底。`skip_review` 相关协议/工具说明同步包含 max_candidates 与 prior handoffs。旧测试中「第 3 次 handoff skip_review 成功」改为新回合后验证。
- 审查修正 2（结构化退码字段）：`candidateContainers()` 补真实 DSH 的 `payload.meta` 与 `payload.message.meta`；**不读** live-only 的 `payload.value.exitCode`，也不猜文本。实测 DSH 0.3.0-rc.4 durable `tool/result` 没有 exitCode/jobId（pwsh `meta` 仅 cwd），因此当前 Host 下该功能不会生效且不会报错，只按 `isError` 判定。需要 Host 在 durable `tool/result` 的 `meta` 或顶层补 `exitCode`/`exit_code` 与 `jobId`/`job_id`/`terminalId`/`terminal_id`；补齐后 live 与 replay 共用一个分类器、计数一致。README 的已知限制已写明。
- 测试：`test/tool-result.test.js` 新增 4 项（meta 退码、meta jobId、允许退出码/去重、live value 不读取与无 meta 时按 isError）；`test/plugin.test.js` 新增「prior handoff / clear_open_items 不能跳过复核」并适配旧 skip_review 用例；既有零退出码集成测试改用 DSH 真实 `meta` 形状。`npm run check` 通过（`client.js` 53609 字节，100/100）。未重装 profile、未真机复测。

## 17. 2026-12-24 0.2.1：真机会话 e91a 问题修复与 GUI 配置

真实会话 e91a 的分析（[session-e91a-analysis/REPORT.md](../session-e91a-analysis/REPORT.md)）暴露了预算耗尽、跨回合约束和退出码三条链路的问题；本节记录 0.2.1 对它们的处理，并取代前文关于“durable `tool/result` 没有退码、无法修复”的早期结论。

### 17.1 预算耗尽与跨回合

- 以前预算耗尽时上下文写 `report_unresolved_items_for_next_turn: yes`，且 `create_goal` 被只读护栏拦下，导致 Planner 只能口头承诺“下一回合继续”，实际只能等用户发“继续”。现在上下文改为 `unresolved_items_remaining` 与 `next_turn_autocontinue: none`，明确不得再承诺自动续接，也不得再调用 `orchestrator_handoff`；有剩余工作且 DSH 提供 goal 工具时，Planner 可在预算耗尽后调用 `create_goal`，`update_goal` 始终允许（两者都不改变工作区）。被护栏拒绝的 shell 命令提示也不再把 handoff 说成出路。
- `turn/start` 不再只看 `openItems`：若上一回合 `activePlan` 仍在、`handoffCount >= maxHandoffsPerTurn` 且 `reviewLatch !== true`，即使 `openItems` 为空也保留 `lockedCriteria`、`maxCandidates`、`waivers`、`lastEvidence`。已进入复核或预算未耗尽的回合保持原清理行为。该条件来自旧日志中 Turn1 6/6 预算耗尽、6 条锁定条件在 Turn2 seq 1000 被清空的证据。

### 17.2 结构化退码：DSH job 生命周期

- 旧实现只从 `tool/result` 的结构化字段读取退码，而 DSH 0.3.0-rc.4 的 durable `tool/result` 不包含 `exitCode`/`jobId`；真实会话中 110 个 PowerShell 作业有 5 个 exit=1 但 `message.isError=false`。新增 `stateVersion: 8` 的 `jobRuns`（最多 64 条；turn/start、on/off 清空）：projection 折叠 `job/registered` 与 `job/settled`，用 `toolCall.callId`/`rootCallId` 关联。只有 `status === 'completed'` 且 `detail` 整体匹配 `exit code: N` 时才记录退码；不读 live-only 的 `value.exitCode`、不解析 stdout/stderr。
- live `tools/result` 用 `findJobRunForCall(state, exec.callId, exec.rootCallId)` 取得同一 `jobId`/`exitCode`，durable `tool/result` 折叠从自身 `jobRuns` 取；二者传给同一个 `classifyToolResult`。因此 `allowed_exit_codes` 与按 jobId 去重现在对带 job 事件的 shell 生效且重放一致，无需 Host 修改 `tool/result`；没有 job 事件时退回 `isError`。

### 17.3 复核与护栏文案

- `buildReviewMessage` 的独立抽查明确要求 “fresh” 证据；若 Executor 已向用户给出完整最终答复，Planner 只补充简短验收结论或修正，不重复长答复。
- PowerShell 只读白名单没有放宽（变量、script block、子表达式、重定向仍拒绝）；拒绝消息改为明确说明边界并建议用 `read`/`glob`/`grep`，预算耗尽时给出一致指引。

### 17.4 GUI 配置

- `src/config.js` 导出 zod 4 的 Standard Schema `Config`，由 DSH 的配置加载器校验并补全默认值；`src/plugin.js` 和 `index.js` 同步导出。`cordis.patch.yml` 是 bundle 默认值，profile 中的覆盖经 DSH `configEditor` 写入。
- 新的 `/orchestrator config` 命令族（`show`、`set key=value ...`、`reset`）用到的配置写入点是 `ctx.get('configEditor').edit(ctx.fiber.entry, ...)`；普通配置字段会触发插件重启。命令返回值就是完整配置 JSON，客户端无需额外远程接口。
- 模型菜单编排面板加入「配置…」入口（同一 `conversation.input.model.pane` slot）：异步通过已有 `remote.commands.execute` 取当前配置；7 个字段（布尔、整数、逗号分隔的工具名）在客户端校验；保存和恢复默认均显示 JSON 回执或错误。配置页保留面板的 Tab 焦点环、Escape 返回与焦点恢复。

### 17.5 验证

- 新增测试覆盖：Config schema、`/orchestrator config` 解析与校验、job 生命周期 live/durable 退码与 turn 重置、预算耗尽后的跨回合约束保留、`create_goal`/`update_goal` 的预算门控、配置命令经 fake `configEditor` 保存与重置，以及配置 pane 的加载/保存/错误/返回 DOM 流程。
- `npm run check` 通过：111/111 测试，client.js 构建约 72 KB。未重装 profile，未做新的真机验收；旧会话日志仅用于离线重放。

## 附：术语

- **turn（回合）**：一条用户消息到最终答复之间。`agent/turn-stopping` 在回合将要关闭前触发。
- **step（步）**：一次模型调用及其工具往返。模型选择在每一步准备时固定；换模型影响下一步，不会打断当前步。
- **handoff / 交接**：Planner 写完计划交给 Executor。
- **replan / 交回**：Executor 因触发条件或失败把工作交回 Planner 修改计划。
- **route（路由）**：DSH 的完整模型选择：provider + model +（可选）reasoning effort。
- **pending / lastUsed / next**：`model/selection` 选中的待用模型 / 最近一次请求实际用的模型 / GUI 的 `next = pending ?? lastUsed`。
- **suspended / halted**：用户手动切到两条路由之外而暂停 / 换模型压缩失败后的编排暂停；都不是独立 phase。
