# 双重代码审查与闭环处理

本规则覆盖所有正式 Pull Request（代码、配置、资源、依赖、文档）。目标是实际发现和修复问题，而不是只留下审查请求。遵循原有测试、权限和发布规则。

## 1. 请求两个审查

1. 从最新目标分支建立独立分支，完成适用的本地验证，创建 ready-for-review PR，注明范围、风险、测试结果、未验证项。
2. 默认分支已启用 GitHub ruleset “Copilot automatic review”。检查 PR 的 Reviewers、Conversation 和 Files changed，确认 Copilot 已被请求或已返回结果。自动机制需要账号享有 Copilot code review 及可用额度；缺失时在 GitHub PR 的 Reviewers 中选择 Copilot，或使用已认证 CLI：
   ```sh
   gh pr edit PR_NUMBER --repo OWNER/REPO --add-reviewer @copilot
   ```
3. 若 Codex GitHub 集成没有自动请求同一 HEAD 的 review，在 PR Conversation 新建一条独立评论：
   ```text
   @codex review
   ```
   命令依赖真实 Codex GitHub 集成与授权。不要把评论已发出等同于审查正在运行或完成。检查两者实际状态；不要重复请求已在运行或已完成当前提交的审查。不要为探查额度反复空提交、重跑 CI 或新增付费服务。

## 2. 审查内容与证据

- 审查者应以实际 diff、仓库说明、可复现证据为依据，关注正确性、安全、性能、兼容性、回归、测试覆盖与维护成本；不要把没有根据的建议当作缺陷。
- 本仓库重点：关注 Xiaomi Vela 快应用 API 与手表/手环兼容性、低内存和资源释放、触屏适配、离线提醒触发/重启恢复/时区变更、持久化一致性、AstroBox 同步与隐私；保留原项目作者署名、许可证和既有功能。
- PR 作者或执行智能体主动查看两个审查者的总评、行内评论、线程解决状态、Conversation 和适用的 CI；检查审查对应的 commit SHA，旧提交的结论不是最新版的审查结果。即使没有行内评论，也需要确认审查确实完成。
- 在 PR 记录双方发现的问题、位置、严重程度、判断、修复提交/不采纳理由和验证证据；相同问题可合并处理，但保留两个来源。修复真实缺陷；P0/P1、等价阻断问题或其他未排除的安全/数据/生产风险必须解决。P2/P3 等也要逐项评估，有意延后须记录原因和待办。
- 修改后执行适用的测试，复查修复及可能的回归；对新 HEAD 重新请求 Codex 和 Copilot 审查（继续复用正在运行或已经覆盖此 SHA 的审查，不自动对每个临时 push 重跑）。只有亲自核验处理结果后才解决相关线程。重复直至两个审查者均已完成最新版且无未处理阻断风险。

## 3. 完成条件

- 记录准确 PR、HEAD SHA、双方状态、审查结果链接、逐项处置、CI 与实际测试证据。
- 未返回、失败、无法访问或额度不足即为待审/阻塞，不得声明通过。只有所有者明确授权时，才可使用独立审查替代并记录其来源、范围、结果与限制，不得冒称任一外部审查通过。审查本身不是 GitHub 人工批准，不自动授权合并、部署或付费。
- 任务尚在运行且能访问 GitHub 时，主动等待、查看并跟进结果；如果外部服务长期未返回、任务不能再执行，留下清晰的待审状态、PR 链接、下一步；继续任务时首先重新检查尚未完成审查的 PR，不宣称会话结束后仍在持续监控。
- 原有分支保护、合并与正式发布的权限边界、测试要求、额度与安全规范保持有效。不得绕过失败检查或虚构测试。文档虽不需要功能性修改，仍需核实差异、链接及适用的仓库验证，不跳过既有明确必需检查。

## 官方操作说明

- [OpenAI Codex GitHub integration](https://developers.openai.com/codex/integrations/github/)
- [GitHub Copilot code review](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/request-a-code-review)
