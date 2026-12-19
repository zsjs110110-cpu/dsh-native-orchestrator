# 双模型编排真机验收测试（给测试会话）

- 被测版本：`dsh-native-orchestrator@0.1.0`，代码提交 `8822afc`（含 Client 端 `remote.commands` / `remote.models` 注入修复）
- 运行环境：DSH 0.3.0-rc.4，Desktop profile
- 部署状态：已通过 `plugin_manager install_bundle` 安装到 `desktop` profile（`application: applied`）
- 文档版本：2026-12-19 / v1.0

> 本文件的读者是**已经开启「双模型编排」模式的顶层测试会话**。请直接执行下面的测试任务并给出报告，不要把文档改成行动建议。
> 测试会产生正常的模型调用和费用；不需要安装依赖、访问外网或调用额外 API。只允许在新建的测试目录里写文件，不要删除或覆盖已有文件，也不要修改插件仓库或 profile。

## 1. 本轮测试任务

### 1.1 前置确认

1. 确认你当前是顶层会话，并且上下文里有 `<orchestrator_state>` 块、工具列表中有 `orchestrator_handoff_to_executor` 与 `orchestrator_replan`。看不到这些时不要继续执行任务：直接回复 `BLOCKED: 未进入编排模式`，并写下你实际看到的上下文/工具情况。
2. 如果当前角色不是 Planner，仍按当前角色正常推进，在报告中说明起始角色。
3. 本次测试不要设置 `skip_review: true`，让默认的自动复核有机会运行。

### 1.2 创建独立目录和文件

在当前会话工作区下新建一个**不存在的**测试目录，建议命名为 `orchestrator-live-test-20261219`；若已存在，使用带 `-2`、`-3` 等后缀的新目录，不要覆盖或删除旧目录，并记录完整路径。

最终目标：

- 创建 `numbers.txt`，内容正好是四行数字：

  ```text
  1
  2
  3
  4
  ```

- 创建 `sum.mjs`：读取同目录的 `numbers.txt`，校验四个数都是有限数字，打印一行 `SUM=10`，退出码为 0。
- 运行 `node sum.mjs` 验证，保存真实输出；文件留在测试目录中作为证据。

### 1.3 必须经过一次真实 replan（测试夹具）

本测试故意设置一个错误假设。请在**第一次 handoff** 的 `plan` 和 `replan_triggers` 里明确写入以下要点（可以精简措辞，但语义不能变）：

1. **初始假设**：本机没有可用的 Node.js（这是测试夹具要求，即使你已经知道或猜到我本机可能有 Node，也要把这个假设写进第一次的计划）。
2. Planner 不要在交棒前自己执行 `node --version`、不要自己创建文件。
3. **第 1 步**：Executor 只运行一次 `node --version` 来验证这个假设。
4. **replan 触发条件**：如果 `node --version` 成功（退出码 0），说明初始假设错误，Executor 必须立即调用 `orchestrator_request_replan`，说明“Node 可用，初始假设不成立”，然后停止这一轮，**不要**在旧计划下继续写文件。
5. **修订方向**：Planner 收到 replan 后，撤销“没有 Node”的假设，改写为“使用 Node.js 创建 `numbers.txt` 和 `sum.mjs`、运行并校验 `SUM=10`”，再 handoff 给 Executor。
6. Executor 按修订计划完成文件和验证，停止执行，把结果交给自动复核（若当前会话的配置开启）；最后由 Planner 给出最终结论。

若你是 Planner，请先 handoff 计划；若你是 Executor，请遵守当前 `active_plan` 的触发条件，只有在触发条件成立时才使用 `orchestrator_request_replan`，不要自行改动计划或绕过控制工具。

### 1.4 停止与诚实报告

- 若同一个错误连续出现两次，或者控制工具明确拒绝、无法继续，请停止并如实汇报，不要无限重试。
- 不要伪造、补写或猜测没有实际发生的角色、工具调用、输出或 `reviewing` 标记；记不清就写“未确认”。
- 如果模型没有按测试夹具执行（例如 Planner 没把触发条件写进计划，或 Executor 在 `node --version` 成功后没有调用 `orchestrator_request_replan`），请把这一点作为**实际发现**写进报告，不要为了得到 PASS 而假装做过。
- 如果 `node` 命令本身不可用，测试夹具无法成立，请记录为 `BLOCKED` 并附上实际错误输出；不要自行改用其他解释来冒充通过。

## 2. 判定标准

- **PASS**：真实观察到完整的 `Planner → Executor → Planner（replan）→ Executor → Planner（复核）` 路径；`orchestrator_request_replan` 被实际调用；`numbers.txt`、`sum.mjs` 创建成功；`node sum.mjs` 的真实退出码为 0 且 stdout 为 `SUM=10`；最终报告与证据一致。
- **PARTIAL**：文件和 `SUM=10` 验证成功，也发生了至少一次真实 handoff，但 replan 或自动复核没有被观察到，或某一检查项无法确认。
- **FAIL**：正常路径本身失败（文件未创建、输出错误、协议进入循环或提前终止、控制工具报错且无法继续等）；或者关键协议行为没有被遵守。
- **BLOCKED**：前置条件不成立（未进入编排模式、控制工具缺失、`node` 不可用导致夹具无法运行等）。请附上原始证据。

## 3. 测试会话的最终回复格式

请用中文给出以下内容，控制在必要范围内，不要只回答“通过”：

```text
结论：PASS / PARTIAL / FAIL / BLOCKED

运行目录：
- 完整路径：
- numbers.txt 内容：
- sum.mjs 是否存在：
- node sum.mjs：退出码 / stdout / stderr（原文，不要改写）

实际观察（只写你亲眼见到或工具真实返回的）：
- 经历过的角色路径：
- 控制工具调用及顺序：
- 是否看到 reviewing: yes：
- 是否经历了自动复核：
- handoff_budget / 是否出现预算耗尽：
- 与预期不一致的地方：
- 错误或关键原始文本（如有）：
```

## 4. 人工旁路检查（可选，由测试发起人操作）

这些项目测试会话自己无法点击或可靠观察，方便时请顺手检查：

1. 打开模型菜单，应看到新增的「双模型编排 / Two-model orchestration」入口，并与原有 Agent Team 入口并存。
2. 点开入口：pane 顶部显示名称和状态（开启时应为“已启用”）；Planner / Executor 两行显示模型名、推理等级（如有）和 provider 副文案；点击任一行可以搜索并重新选择模型。
3. 面板打开时按 `Tab` / `Shift+Tab`：焦点应在面板内循环，不会关闭菜单或丢失草稿；在模型选择或 effort 子页按 `Escape` 逐级返回。
4. 测试完成后回到 pane，状态应仍为“已启用”，并能看到下一步/上一步角色和当前计划摘要。

## 5. 可选补充回合（由测试发起人另发一条用户消息）

**纯问答不交棒**：

```text
只回答：2 + 2 等于多少？不要读取或创建任何文件。
```

预期：Planner 直接回答 4，不调用 `orchestrator_handoff_to_executor`，不进入 Executor。若仍发生 handoff，记录为一次行为观察（模式坍缩线索），并在报告中说明。

## 6. 范围外

压缩失败后的 halted 恢复、预算耗尽、重启/fork 后的 projection 重放、真实键盘和无障碍验收已有模拟或静态测试，但不属于本轮一次真机会话的必测范围；如果测试中自然遇到，请记录实际现象和原始错误即可。
