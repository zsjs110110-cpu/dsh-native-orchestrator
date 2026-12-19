# 实现审计报告（第二轮）

- 日期：2026-12-19
- 审计对象：`https://github.com/zsjs110110-cpu/dsh-native-orchestrator`
  本机克隆 `F:\new work\dsh-native-orchestrator`，HEAD = `origin/main` = `b0d2271`（工作树干净）
- 上一轮：`AUDIT-20261219.md`（对 DESIGN.md 草案的审计）
- 审计方式：**读实现源码 + 跑测试 + 重建比对 + 逐条对照 DSH 0.3.0-rc.4 实物源码**
- 结论：**上一轮的 2 个阻断级问题和无界循环缺口都已正确闭环，实现质量高。本轮没有阻断级缺陷；有 1 个中等级功能缺陷、1 个中等级不变量违背、以及一个很大的客户端覆盖缺口。**

---

## 0. 本轮实际执行的动作

| 动作 | 结果 |
|---|---|
| `npm test` | **56 项全过，0 失败**，197ms |
| `npm run build` 后 `git status` | **干净** → 提交的 `client.js` 与 `src/client` 逐字节可复现 |
| 密钥扫描（gho_/ghp_/github_pat_/sk-/AKIA/PRIVATE KEY/api_key） | **无命中** |
| `git ls-files` | 36 个文件，无 node_modules、无 .tmp、无日志 |
| DSH 源码核对 | 沿用上一轮证据根 `F:\new work\_dsh_src\dsh\node_modules\@deepseek-ai\`（SHA256 已校验） |
| CSS 主题 token 核对 | 9 个 `--dsw-alias-*` 变量**全部**在 DSH 内置包中实际使用，无生造名 |
| React 版本核对 | 宿主 `dsh-client-ui-react` 用 `react: ^19.3.1`，与插件 devDep **一致**；用到的 hook 全部 React 18+ 兼容 |

**下文 `src/...`、`test/...` 相对仓库根；`包名/src/...` 相对 DSH 证据根。**

---

## 1. 上一轮审计问题的闭环核对

| 上轮编号 | 状态 | 实现证据 |
|---|---|---|
| **B1** 换模型压缩门 | **已闭环** | `src/plugin.js:88-115` `validateRoute` 调 `ctx.llm.resolveModelInfo` 并硬拒无 `contextWindow` 的路由；`:634-638` 窗口更小给警告；`src/projection.js:334-347` 识别 `MODEL_SWITCH_COMPACTION_FAILED` → `halted`；`src/plugin.js:337-348` 回退 `lastUsed` |
| **B2** 摩擦检测覆盖面 | **已闭环（诚实降级）** | DESIGN:139 明确改名"硬故障兜底"并写清**不覆盖编译/测试失败**及其源码原因；README:64 同步 |
| **G1** 复核无界循环 | **已闭环** | `src/projection.js:312-321` 从 `user/message` 的插件 source kind 折出 `reviewLatch`/`frictionLatch`；`src/plugin.js:447-448` 双闸（durable latch + live `reviewPending`）；`:304-305` 成功 handoff 重新布防 |
| **G2** 纯函数行里的副作用 | **已闭环** | `src/projection.js:150-152` 明写 apply 不做副作用；`src/plugin.js:329-336` 用 live `session/event` 监听 `turn/start` 做 select |
| **G3** 重挂 on 的语义 | **已闭环** | `src/projection.js:188-201` `on` 成功即清 activePlan、预算、streak、双 latch、halted |
| **G4** pending vs lastUsed | **已闭环** | view 同时给 `nextRole`/`lastRole`（`src/projection.js:76-77`）；工具角色校验用 `nextRoleOf`（`src/plugin.js:164/222`），GUI 两个都显示（`OrchestratorPane.jsx:452-453`） |
| **G5** 原生换模型通知 | **已闭环** | DESIGN:68 写明同模型双 effort 不发通知、不过压缩门；`src/plugin.js:630-633` 与 `src/protocol.js:118-120` 都提示 |
| **G6** 工具可见性机制 | **已闭环** | `src/plugin.js:282-321` `syncTools` 用 `agent.ctx.tools.register` 的 disposer，含部分注册失败回滚 |
| **G7** 命令作用域/recordInput/projection 声明 | **已闭环** | 命令全局注册（`:681`）+ 子代理拒绝（`:572-574`）；未设 `recordInput:false`；projection 带 `stateSchema`/`stateVersion`/`init`/`wire.viewSchema`/`wire.view`（`src/projection.js:379-402`） |
| **G8** 并行批次与时序 | **已闭环** | `isConcurrencySafe: () => false`（`:154/212`）；DESIGN:139 写明 `tools/result` 早于 durable 追加、重放不得假设因果 |
| **F1–F5** 事实性错误 | **已修正** | DESIGN:219-220 改成正确机制并给出快照累积成本估算；DESIGN:339 逐条列出 |
| **C1/C2** 工程量与成本 | **已写入** | DESIGN:222 给出"最多 6 次交接 / 约 12 次换人 / 最多 6 份计划快照"，并明说**不是 token 天花板** |
| **A1** 模式坍缩验收 | **已采纳并修正** | DESIGN:300/312 列为真实模型行为评测，并正确指出"Planner 绝不先写工具"只能在真实样本中度量、不是确定性断言 |
| **§12 待拍板** | **已改为决议** | DESIGN:314-340「已决议的设计选择」+ 逐条采纳表 |

**另有两处实现做得比审计建议更好，值得记下来：**

1. `isConcurrencySafe: () => false` 不只是保守——它把 handoff 变成**独占屏障**。DSH 的调度器对 exclusive 工具单独成组（`dsh-tools/src/batch.ts:81`）并在组内先提交 durable 结果再放下一个（`:140-156`），分类逻辑在 `dsh-tools/src/pipeline.ts:170-180`。因此同一步内 Planner 连发两次 handoff 时，第二次会读到已递增的 `handoffCount` 且角色已变 executor → 被正确拒绝。**预算与计划覆盖的并行漏洞被这个选择关掉了。**
2. `waitForSharedCatalogRefresh`（`src/client/index.jsx:11-49`）对 `catalog.refresh()` 返回 `void` 做了防御（`pending != null && typeof pending.then === 'function'`），而 DSH 的 `refresh()` 确实返回 void（`dsh-client-ui-model-selection/src/client/catalog.ts`）。同时 `directoryFor` 的 error 会经 `syncInputs` 传播到 `directory.store.status='error'`（`directory.ts:183`），所以 30s 超时不是唯一失败路径。**这条私有字段耦合有优雅降级。**

---

## 2. 本轮缺陷

### D1（中）— `reviewing: yes` 在复核步本身永远不出现，晚一步

`src/protocol.js:45`：
```js
if (role === 'planner' && state.reviewLatch) lines.push('reviewing: yes')
```

但 `reviewLatch` 由 `user/message`（复核 steer 消息）落账才置位（`src/projection.js:314-316`），而 DSH 的顺序是：

- `dsh-agent-loop/src/agent.ts:433-437`：`refreshContext` → 求值 context provider → 生成快照；
- `:446-455`：**之后**才把 claimed 消息（含复核 steer）追加为 `user/message`。

⇒ 复核步构建上下文时 `reviewLatch` 仍是 `false`。若 Planner 复核只有一步（直接给最终答复，最常见），`reviewing: yes` **一次都不会出现**；只有 Planner 复核时又调了工具、产生第二步，才会带上它。

影响：DESIGN:210 承诺运行时上下文包含"是否为复核"，实际晚一步；落进历史的那份快照对复核步的标注是缺失的。行为上不会坏（steer 文本本身已明确指示复核），但这是一个**承诺了却不在位的信号**，且现有测试测不到（见 A2）。

修法二选一：
- **最小**：删掉 `reviewing` 这一行，并把 DESIGN:210 的"是否为复核"改成"复核指令由 steer 消息承载"。诚实且零风险。
- **保留信号**：改成在上下文构建时就能从 projection 算出的事实（例如 `lastRole==='executor' && nextRole==='planner' && activePlan!=null`），但要注意 replan 后的 Planner 步也满足这个组合，需要额外区分，别引入误标。

### D2（中）— 三个 live 内存字段与 projection 并存，README 的"全部状态由 projection 折叠"不成立

README:69 写"**所有**编排状态由 `orchestrator` session projection 从既有会话事件折叠得到"。实际有三个字段不是：

| live 字段 | 位置 | 与之并存的 projection 字段 |
|---|---|---|
| `record.errorStreak` | `src/plugin.js:401`（**它才是驱动摩擦判定的那个**，`:413`） | `consecutiveErrorResults`（`src/projection.js:290/309`） |
| `record.reviewPending` | `src/plugin.js:451` | `reviewLatch` |
| `record.frictionLatched` | `src/plugin.js:415` | `frictionLatch` |

两个计数器**重置时机不同**，可具体复现分歧：
- live 在 `turn/start`、`turn/end`、命令 on/off 成功、以及 `!isOrchestratorActive` 时都清零（`src/plugin.js:330/338/369/379-381`）；
- projection 只在 `turn/start` 和成功 handoff 时清零（`src/projection.js:303/327`），**暂停不清**。

⇒ 具体后果：**重启/恢复后**，projection 重放出 `consecutiveErrorResults = N`，而 `installAgent` 新建的 `record.errorStreak = 0`。GUI 显示 N，检测器却要重新攒满 2 次才交回。暂停再恢复时同样错位。

`reviewPending`/`frictionLatched` 是"消息已投递但尚未落账"的窗口标记，**本质上无法从日志恢复**，留在内存是对的（README:64 对摩擦这一条已诚实披露）。问题在于 `errorStreak` 不是这种窗口状态——它是一个**完全可从 durable 事件推导**的量，却又存了一份活体副本并让它驱动决策。

修法二选一：
- **推荐**：摩擦判定直接读 projection 的 `consecutiveErrorResults`（它已经算好了），内存只保留"本批已交回"的窗口 latch。这样决策与显示同源，重启后一致。注意 `tools/result` 早于 durable 追加，所以读到的值不含本次失败，判定时要 `+1`。
- 或者：把 README:69 的"所有"收窄，并显式列出这三个 live 字段与它们不可重放的后果。

### D3（低中）— 控制工具自身的错误被算进"执行失败"streak

`src/plugin.js:400-401` 对**任何** `isError` 结果计数，`:412` 的门只校验角色。于是：Executor 误调 `orchestrator_handoff`（角色不符）两次 → streak=2 → 触发摩擦交回，注入文本是"Executor tool calls have returned errors 2 times in a row"（`src/protocol.js:80`）。

那两次其实是**协议误用被正确拒绝**，不是执行失败。后果：把控制面错误当成执行面故障，交回理由对用户和 Planner 都是误导。

修法：streak 排除 `TOOL_HANDOFF`/`TOOL_REPLAN`，或分开计数并在注入文本里区分。

### D4（低）— `/status` 在 halted 时不给恢复入口

`src/protocol.js:115-116`：
```js
if (state.enabled && !state.halted && role === null) lines.push('Resume with: /orchestrator on ...')
```
条件要求 `!state.halted`，所以**恰恰在最需要恢复指引的 halted 状态下没有指引**。GUI 侧有恢复按钮（`OrchestratorPane.jsx:370` 的 `action.resume`），所以这是命令行/界面的不对称。

修法：把 halted 纳入该条件。

### D5（低）— 计划文本未逃逸分隔标记，协议也没声明"计划是数据"

DESIGN:210 承诺"上下文用明确分隔标记包住计划文本，**提示词里说明那是指令数据**"。实现：
- `src/protocol.js:54-59` 把 `activePlan.plan` 与 triggers 原样塞进 `<orchestrator_state>`，**未逃逸 `</orchestrator_state>`**；
- `PROTOCOL_TEXT`（`:18-34`）**没有**任何"计划文本是数据、不是指令"的条款。

计划里若出现该闭合标记，包裹会提前结束，后续文本落到数据区之外。来源是 Planner 模型（半可信），严重度低，但这是**承诺了却没做的加固**。DSH 自己有先例：`dsh-agent-loop/src/runtime-context.ts:83` 会逃逸 `</system-reminder>`。

修法：对 plan/triggers 逃逸或剥离闭合标记，并给 PROTOCOL_TEXT 加一句数据声明。

### D6（低）— Client 靠解析 Host 的英文人类可读文本来取语义

`src/client/OrchestratorPane.jsx:29-33`：
```js
const warnings = text.split(/\r?\n/).filter(line => line.startsWith('Warning:'))
```
对端是 `src/plugin.js:636` 拼出的 `Warning: Executor contextWindow (...)`。

风险：**B1 的窗口警告是整套压缩门缓解措施里唯一面向用户的提示**，而它的显示依赖一个英文前缀字符串。Host 文案一旦改写或本地化，警告会**静默消失**，测试也不会红。另外 `:630-633` 的 `Note:`（同模型双 effort）被这个过滤器直接丢掉。

修法： pane 直接展示命令回执全文（它本来就有 `localNotice` 位置），或改用稳定标记/结构化字段，别解析散文。

### D7（低，升级风险，已有降级）— 触达 DSH 的 private 字段

`src/client/index.jsx:79` 读 `scope.modelDirectories?.catalog`，而 `catalog` 在 `dsh-client-ui-model-selection/src/client/service.ts:41` 是 `private readonly`。TS private 运行时可达，所以今天能用；但这与 DESIGN:36"升级 DSH 时依赖面更小"的目标相反。

**已有优雅降级**（`typeof catalog.refresh === 'function'` 不成立就走 `remote.models.catalog()`），所以不会崩，只会失去"刷新同时更新原生菜单"的附加收益。保留即可，但应在 README 的已知限制里点明这条私有耦合。

### D8（低，与全部参照物不一致）— `dsh.client.immediately: true` 没有必要

`package.json` 声明了 `immediately: true`。据 `dsh-package-manifest/src/types.ts:93`，它是"Boot phase-one registration barrier"；而 phase-one 存在的目的是允许 `provides`（`dsh-client-modules/src/client/system.ts:286-299`）。**本插件没有 `provides`**，所以这个标记买不到任何东西，只是把自己放进最早的启动层。

对照：本机 Desktop profile 已装的 4 个第三方 client 插件（`dsh-better-sidebar`、`dshmarket`、`dsh-cost-meter`、`billion-context`）**全部没有** `immediately`。另外 stage-one 行不能使用脚本隔离（`dsh-client-modules/src/index.ts:1126-1127`）。

修法：去掉 `immediately`，除非有明确理由并写下来。

### D9（信息）— zod 版本漂移

仓库解析到 `zod 4.6.7`（`package.json` 写 `^4.6.6`），DSH 各包**精确钉** `4.6.6`。今天没问题：registry 对 schema 是**结构化消费**，`dsh-session-projection/src/index.ts:231` 的类型就是 `{ parse(value: unknown): unknown }`，`:710/:737` 只调 `.parse()`，无 `instanceof`。记下这条，以免将来 zod 大版本变化时静默失效。

### D10（信息）— 样式走内联 `<style>`，且会重复

`src/client/Style.jsx` 在 Summary 与 Pane 中各渲染一次 `<style>`；pane 打开时页面上会有两份相同 CSS。DSH 有 sanctioned 的样式通道：`dsh-package-manifest/src/client-module.ts:4-18` 的 `meta.stylesheets`，而 `scripts/build-client.mjs` 没有产出 `meta`。纯观感/整洁问题，不影响正确性。

### D11（信息）— `parseRouteToken` 注释与行为不符

`src/routes.js:40-42` 注释称"provider-owned ids with `@` remain usable when no effort is given"，但 `:55-62` **无条件**在最后一个 `@` 处切分。含 `@` 的 model id 无法表示（会被 `validateRoute` 明确拒绝，不会静默错）。README:49 已诚实描述实际行为。改注释或加转义即可。

---

## 3. 覆盖缺口

### A2（大）— 775 行的 pane，测试只覆盖到 loading 分支

`test/client-bundle.test.js:236-271` 用 `renderToStaticMarkup`（服务端渲染）：
- **`useEffect` 完全不执行**；
- 因此 `draft` 永远是 `null`，`OrchestratorPane.jsx:765` 走 loading 分支；
- 测试第 270 行 `assert.match(paneHtml, /loading/)` **正是在断言这一点**。

⇒ 以下全部**零渲染覆盖**：主面板两行路由、状态盒、启用/应用/恢复/关闭按钮、模型选择子页、effort 子页、搜索过滤、供应商失败提示、以及 **10 个以上的 `useEffect`**（草稿初始化、外部路由变更时的草稿同步、焦点管理、busy 后焦点归还、view 落地后补焦点、目录刷新竞态丢弃旧响应）。

这些恰恰是最容易出错的代码：`OrchestratorPane.jsx:88-96` 的 `freshCatalog` 失效判定、`:158-174` 的草稿跟随/保留策略、`:291-328` 的刷新竞态，都是纯逻辑，**完全可以用 jsdom + act 做确定性测试**，不需要真实 DSH。

建议：加一个 jsdom 渲染测试组，至少覆盖
1. view 从 null → 有值时草稿按"已保存路由 / 当前模型预填"两条路径初始化；
2. 草稿脏时外部路由变更不被覆盖、草稿干净时跟随；
3. `submitDraft` 在 draftChanged 两种取值下发出的命令行正确；
4. halted / suspended 下主按钮标签与可用性；
5. 目录刷新期间宿主推送新快照时旧响应被丢弃。

### A1（中）— DESIGN 承诺的"重启/fork/压缩后与全量重放一致"没有对应测试

DESIGN:298/311 明确列了这一项。实际 `test/projection.test.js:120` 只断言 `projection.init({}, 3)` 等于初始状态（即 init 忽略 inheritedEventCount）。`applyAll`（`:22`）被用了 40 次，但**没有任何测试把同一串事件一次性重放与增量折叠做对比**，也没有 fork 前缀继承的场景。

纯折叠使重放等价在数学上成立，所以这条本身风险低；**但 D2 的 live/projection 分歧正是这类测试会抓到的东西**，而它现在无人看守。

### A3（中）— 模式坍缩只有真实模型评测，没有低成本哨兵

DESIGN:312 正确地把坍缩率归入真实样本评测。但可以再加一条**不花钱的哨兵**：mock 模型脚本里让 Planner 直接调 `write_file`，断言插件**不会**阻止它（软约束的如实反映），并把该行为写成显式测试。这样"软约束不是安全边界"这条 README:89 的承诺就有测试背书，而不是只靠文字。

### A4（已知且已诚实披露）— 无真实运行时/页面验证

README:5 与 :95 明确写了未安装、未真实调用、未页面视觉验证。本轮确认：
- 客户端测试是服务端渲染，**没有任何浏览器/DOM 验证**；
- 因此焦点行为、Escape 逐级返回、240px pane 内的实际排版、深浅色主题下的对比度，**全部未观测**。

CSS token 名已逐个核对为真、背景全为 transparent + 主题色（无白字白底风险），但**这不等于视觉验证**。安装后必须人工走一遍。

---

## 4. 仍未验证项（精确到还剩哪一项）

代码层能结案的都已结案。剩下的**只能**靠安装后实机：

1. **B1 真实阈值**：两条真实路由的 `contextWindow` 与 token 估算下，handoff 是否触发摘要、是否可能 `MODEL_SWITCH_COMPACTION_FAILED`；halted → 回退 → `/on` 恢复的完整链路。
2. **D1 的实际表现**：复核步的运行时上下文里到底有没有 `reviewing` 标记（源码已判定为"没有"，实机确认一次即可）。
3. **A2 的 DOM 行为**：焦点循环、Escape 逐级返回、pane 在 240px 下的排版与主题对比度。
4. **A1 的重启/fork**：真实 session 恢复与分叉后，projection 与 live 字段是否如 D2 预测那样错位。
5. **模式坍缩率与 `skip_review` 使用率**（需真实模型、需用户同意）。

---

## 5. 建议修复顺序

**D2 → D1 → A2 → D3/D4/D5/D6 → D8/D11 → 其余信息项。**

理由：D2 是唯一违背已声明不变量、且会在重启后产生可观测错位的问题；D1 是承诺信号不在位；A2 是最大的未测面且可用确定性测试补齐，不需要花钱。D8/D11 是一行改动。

**安装进 profile 与真实模型付费样本，仍需用户另行同意**——README 与 DESIGN 都已正确设了这道门，本轮不触碰。

---

## 6. 一句话总结

**上一轮的三个致命问题都被正确修好了，而且有两处（独占屏障、私有字段降级）做得比建议更稳。**
本轮没有阻断级缺陷。真正要处理的是：一个晚一步的复核标记（D1）、一份与 projection 并行的活体错误计数（D2）、以及 775 行 pane 只测到 loading 分支的覆盖缺口（A2）。