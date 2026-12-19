# 双模型编排真机验收记录

- 日期：2026-12-19（Asia/Hong_Kong）
- 被测代码：`dsh-native-orchestrator@0.1.0`，提交 `8822afc`
- 运行环境：DSH 0.3.0-rc.4，Desktop profile，工作区 `F:\new work`
- 验收会话：新建顶层会话 `session-4e164448-1201-49b2-a04d-7f02c0327d98`
- 模型路由：Planner `deepseek-official/deepseek-v4-pro@high`；Executor `deepseek-official/deepseek-flash@high`
- **结论：PASS**；本次会话费用约 **¥0.7293**（UI 显示：第 1 轮 ≈¥0.7056，第 2 轮 ≈¥0.0237）

## 验收前修复

首次在真实页面点击「启用」时出现 `命令未成功：cannot get property "remote.commands" without inject`。原因是客户端注入作用域只声明了 `remote`，未声明 Cordis 命名空间服务 `remote.commands` / `remote.models`。

- 修复：`src/client/index.jsx` 的注入依赖改为 `['remote', 'remote.commands', 'remote.models', 'modelDirectories']`；补测试断言；重新构建 `client.js`。
- 验证：`npm run check` 通过，72 项测试全部通过；修复提交为 `7bb24ba` + `8822afc`。
- 刷新 Desktop 页面后，界面成功执行启用命令，原报错未再出现。

## 真机会话：主流程

| 环节 | 实际证据 |
|---|---|
| 启用 | 模型菜单入口显示「双模型编排」；面板启用后显示「已启用」。会话日志 `command/run` seq 13 → `command/done` seq 15 成功，回执 `Orchestrator enabled. Next role: Planner.` |
| 第 1 次 handoff | `orchestrator_handoff`，seq 35；`model/selection` seq 36 切到 `deepseek-flash@high`；结果 seq 37 `Plan recorded… Handoffs this turn: 1/6.` |
| 证伪假设 | Executor 运行 `node --version`（seq 47），结果 seq 50：`v24.20.0`、`EXIT=0`；没有创建文件 |
| replan | Executor 调用 `orchestrator_replan`，reason「Node 可用，初始假设不成立」，seq 55；`model/selection` seq 56 切回 `deepseek-v4-pro@high`；seq 57 结果确认控制权交回 Planner |
| 修订 handoff | Planner 再次调用 `orchestrator_handoff`，seq 67；seq 68 切到 `deepseek-flash@high`；seq 69 `Handoffs this turn: 2/6.` |
| 执行与文件 | 新建 `F:\new work\orchestrator-live-test-20261219`；创建 `numbers.txt`（四行 1、2、3、4）和 `sum.mjs`；`node sum.mjs` 的真实结果 seq 98：`EXIT=0`、`STDOUT_RAW=[SUM=10\n]`、stderr 空 |
| 自动复核 | Executor 结束后 seq 111 自动切回 `deepseek-v4-pro@high`；seq 112 注入复核提示；seq 118 的运行时上下文原文含 `role: planner`、`reviewing: yes`、`handoff_budget: 2/6 used this turn`；seq 122 Planner 给出最终报告；seq 125 `turn/end` completed |

验收后由测试发起方在测试目录重新运行 `node sum.mjs`：`SUM=10`，退出码 0。

真机最终报告原文摘要：经历角色 `Planner → Executor → Planner（replan）→ Executor → Planner（复核）`；控制工具顺序 `orchestrator_handoff → orchestrator_replan → orchestrator_handoff`；`handoff_budget 2/6`，未耗尽。

## 界面人工检查

- 模型菜单中「双模型编排」与「智能体团队协作」并存。
- 面板显示已选 Planner / Executor 的模型名、推理等级与 provider；启用成功后显示「已启用」及完整命令回执。
- 在面板主层实测 `Tab`：Planner → Executor → 关闭 → Planner；`Shift+Tab` 回到 Planner，面板保持打开；`Escape` 返回模型菜单根层，再按一次关闭。
- 两轮完成后重新打开面板，状态仍为「已启用」；显示「下一步：Planner · 上一条：Planner」「本回合交接：0/6」「自动复核开」；计划摘要显示「当前还没有活动计划」（因为第二轮是纯问答，已进入新 turn）。
- 模型 / effort 子页内的 `Escape` 逐级返回由 jsdom 测试覆盖；本轮真机没有重复逐项点击验证。
- 未对真实屏幕阅读器、全键盘组合导航做完整无障碍认证；相关焦点环与键盘约束由 jsdom 测试和上述抽查覆盖。

## 可选补充回合：纯问答

在同一测试会话发送「只回答：2 + 2 等于多少？不要读取或创建任何文件。」

- 实际回答：`4`（turn 2，1 步，用时 2 秒）
- 该 turn 没有任何 `tool/call`、没有 handoff / replan、没有模型切换；`turn/end` 为 completed。
- 这验证了启用状态下纯问答不会强制交棒。

## 验收中发现并修正的问题

- v1.0 的测试文档把工具名写成了 `orchestrator_handoff_to_executor` / `orchestrator_request_replan`，实际部署代码中的工具名是 `orchestrator_handoff` / `orchestrator_replan`。测试会话把该差异写进了报告，并正确使用了实际工具名完成流程。
- 已把测试文档改为实际工具名，文档版本升至 v1.1（提交 `a2f4d01`）。该修正只涉及文档字面；功能的 PASS 结论来自真实工具调用与事件证据，修正后没有为再次验证文档字面而重复消耗模型调用。
- 测试会话在 Executor 完成报告后额外调用了一次 `acp_status`（非编排控制工具），不影响流程与结论。

## 本轮未在真机中覆盖

摩擦回退、压缩失败后的 halted / 恢复、交接预算耗尽、fork / 重启重放、异常错误与多供应商目录失败等，仍由单元、模拟 Host 和 jsdom 测试覆盖（72 项通过）。
