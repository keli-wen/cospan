<p align="center"><img src="assets/logo/cospan.svg" width="330" alt="COSPAN"></p>

<h1 align="center">Cospan：跨 Coding Agent 统一编排 CLI、插件与 MCP</h1>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/cospan"><img src="assets/badges/npm-cospan.svg" height="20" alt="npm: v0.2.6"></a> <a href="#cospan-flow"><img src="assets/badges/cospan-flow.svg" height="20" alt="cospan-flow: workflow"></a> <a href="LICENSE"><img src="assets/badges/license-mit.svg" height="20" alt="license: MIT"></a><br>
  <a href="https://antigravity.google/product/antigravity-cli"><img src="assets/badges/antigravity-plugin.svg" height="20" alt="Antigravity: plugin"></a> <a href="https://developers.openai.com/codex/"><img src="assets/badges/codex-plugin.svg" height="20" alt="Codex: plugin"></a> <a href="#安装"><img src="assets/badges/dsh-plugin.svg" height="20" alt="DeepSeek Harness: plugin"></a><br>
  <a href="https://claude.com/claude-code"><img src="assets/badges/claude-code-plugin.svg" height="20" alt="Claude Code: plugin"></a> <a href="#安装"><img src="assets/badges/grok-plugin.svg" height="20" alt="Grok Build: plugin"></a>
</p>

**跨 Coding Agent 的统一后台协作——让 Claude Code、Codex、Antigravity、DeepSeek Harness、Grok Build 和 Kiro CLI 互相调用。**
零运行时依赖的本地 CLI、原生宿主插件与 stdio MCP Server，既能一句话在后台随手派活，也能把高频配合与无人值守任务沉淀成跨客户端工作流与自动化（[`cospan-flow`](#cospan-flow)）。

[![Cospan 连接 Antigravity、Codex、Claude Code、DeepSeek Harness 与 Grok Build](assets/design.png)](assets/design.svg)

<p align="center"><a href="#安装"><b>安装</b></a> · <a href="#常见用法"><b>常见用法</b></a> · <a href="#cospan-flow"><b>cospan-flow</b></a> · <a href="#底层机制"><b>底层机制</b></a> · <a href="#与同类方案对比"><b>方案对比</b></a> · <a href="#faq"><b>FAQ</b></a></p>

## 40 秒演示

https://github.com/user-attachments/assets/43384bfd-ca36-4d6b-9074-84ca5257cc20

## 安装

需要 **Node.js `>= 20.6`**，并安装你要使用的[客户端](#支持的工具与模型)的 CLI。

> [!TIP]
> <img src="assets/icons/cospan-pixel.svg" width="16" height="16" alt=""> **推荐方式：直接让 AI 帮你安装**。把下面这段话发给你正在用的任意 Coding Agent，它会自动识别你的系统与客户端完成安装并做体检：
>
> ```text
> 请读取 https://raw.githubusercontent.com/keli-wen/cospan/master/docs/INSTALL_FOR_AGENTS.md 的原始内容
> （用 curl 拉取原文，不要只看摘要），按里面的步骤为当前客户端安装并验证 Cospan，最后用中文告诉我结果。
> ```

<details>
<summary>手动分端安装命令</summary>

**CLI (npm, v0.2.4+)**

```bash
npm install -g cospan
cospan doctor
```

**Antigravity (`agy`)**

```bash
git clone https://github.com/keli-wen/cospan.git ~/.cospan/repo
node ~/.cospan/repo/bin/cospan.mjs install --host agy
```

**Claude Code (`claude`)**

```bash
claude plugin marketplace add keli-wen/cospan
claude plugin install cospan@cospan
```

**OpenAI Codex (`codex`)**

```bash
codex plugin marketplace add https://github.com/keli-wen/cospan
codex plugin add cospan@cospan
```

**DeepSeek Harness (`dsh`)**

```bash
dsh plugin --profile desktop add github:keli-wen/cospan
```

_（也可以直接在 DeepSeek Harness 桌面端侧边栏 **Plugins** 里填 `github:keli-wen/cospan` 安装。）_

**Grok Build (`grok`)**

```bash
grok plugin marketplace add keli-wen/cospan
grok plugin install cospan@cospan --trust
```

装完记得重启一次 Claude Code、Codex 或 Grok Build 让插件生效。

**Oh My Pi（`omp` 19.4.9+）**

```bash
omp plugin install cospan
```

新开会话后，omp 会自动加载扩展、Skills 和 MCP 服务。用 `/subagents` 查看 Cospan 任务进度。

</details>

<details>
<summary>更新插件与健康检查</summary>

- **CLI（`npm`）**：`npm install -g cospan@latest && cospan doctor --check`
- **Antigravity (`agy`)**：`git -C ~/.cospan/repo pull --ff-only && node ~/.cospan/repo/bin/cospan.mjs install --host agy`
- **Claude Code (`claude`)**：`claude plugin marketplace update cospan && claude plugin update cospan@cospan`
- **OpenAI Codex (`codex`)**：`codex plugin marketplace upgrade && codex plugin add cospan@cospan`
- **DeepSeek Harness (`dsh`)**：`dsh plugin --profile desktop add 'github:keli-wen/cospan#<tag-or-commit>'`
- **Grok Build (`grok`)**：`grok plugin update cospan`
- **Oh My Pi（`omp`）**：运行 `omp plugin upgrade cospan`，重启 omp 后执行 `node ~/.omp/plugins/node_modules/cospan/bin/cospan.mjs doctor --check`。使用本地链接时，直接更新源码即可。

Claude Code 和 Codex 会按版本号缓存插件，更新完要重启客户端才能生效。随时可以跑 `node <cospan路径>/bin/cospan.mjs doctor --check`（不消耗任何模型额度）检查已安装 CLI 的路径和参数是否正常；Windows 写法和缓存强制刷新细节见 [docs/INSTALL_FOR_AGENTS.md](docs/INSTALL_FOR_AGENTS.md)。

</details>

## 为什么做 Cospan

各家主力编程模型，往往都是在与它协同调教的原生客户端（Harness）里发挥得最好——自带顺手的工具循环、代码检索、沙箱执行与浏览器操控能力，所以真正该被编排的最小单位不是裸模型 API，而是完整的 **`Model × Harness`**。不同生态也各有长板：有的擅长长链路架构设计与规划，有的适合交叉挑刺做深层代码 Review 或直接操作浏览器实测 GUI，有的写前端界面和交互细节很稳，有的适合低成本快速扫库（各端内置的模型简写见[支持的工具与模型](#支持的工具与模型)）。把它们配合起来收益很大；但以前只能靠人在不同终端窗口之间来回复制粘贴“传话”，这些跨端派活与多轮协同本来就该交给 Agent 自己完成。

正如 <a href="https://claude.dev/blog/unhobbling-agent-harnesses/"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/badges/ref-unhobbling-dark.svg"><img src="assets/badges/ref-unhobbling-light.svg" height="20" align="absmiddle" alt="Unhobbling agent harnesses"></picture></a> 所讨论的，随着模型与官方客户端持续演进，替单个 Agent 叠重壳很容易变成过时的包袱——因此 Cospan **不做任何单 Harness 层的改造或优化**（工具循环、编辑原语与提示词调优都属于各家官方 CLI 的 upstream 职责）。沿用 [`agy-staff`](https://github.com/keli-wen/agy-staff) 验证过的思路，Cospan 只专注做好 **`Model × Harness` 之间的异步委派与渐进式披露**：主对话把任务发出去之后不会卡住，也不会被对方翻文件、跑命令的过程刷屏，平时只收回总结好的结论，真要盯进度或查完整执行记录时再拉取即可。临时找帮手用 `/cospan-<工具>` 一句话派活；经常重复的多步闭环，直接用 [`cospan-flow`](#cospan-flow) 沉淀成不挑宿主的跨客户端工作流反复调用。

![Why Cospan 极简线条插画：从人肉传话（You are the router）变成让 AI 之间直接互相派活（Agents orchestrate peers）](assets/why.png)

## 常见用法

直接用 `/cospan-<工具>`（Claude Code 与 Grok Build 里是 `/cospan:<工具>`，Codex 里是 `$cospan:<工具>`）并在指令里写明想要的**模型**、**思考深度（effort）**或**超时时间**，当前宿主会自动在后台完成派发（`send`）、非阻塞等待（`wait` / 限长 `observe`）与同会话追问（`continue`）。

### 统一任务侧边栏（`agy` 和 `dsh`）

装在 **Antigravity (`agy`)** 或 **DeepSeek Harness (`dsh`)** 里时，还会多出一个统一的 Cospan 侧边栏——用极简的 **`本会话 | 全部`** 双 Tab 视角（跨仓库追踪本会话任务、置顶单根/多根工作区、按仓库懒加载折叠历史并自动归并 Git worktree）总览各客户端的后台进度，支持 `Auto`～`150%` 字号缩放，点进 `cospan-flow` 查看阶段拓扑与 `refine` 迭代轮次、看问答详情并按需清理历史记录（[安装方式 ↑](#安装)）：

<p align="center">
  <img src="assets/sidebar-extension.png" width="780" alt="Antigravity (agy) 与 DeepSeek Harness (dsh) 中的 Cospan 统一侧边栏面板截图：左侧为五家任务的统一列表，右侧为 cospan-flow 实时阶段拓扑与 refine 轮次详情页">
</p>

### 跨工具配合的几个常见场景

- <img src="assets/badges/cuj-parallel-review.svg" height="18" alt="Parallel Review"> **后台并发拆单查代码，主窗口照常干活** _（Antigravity → 2× Codex）_ — 把 `webhook/` 和 `retry/` 两个模块分别派给两个独立的 `codex`（`sol`）后台会话并行深挖，主窗口里的 `agy`（`carbon`）照常跑单测改代码，两边查完自动合并唤醒：

  ```text
  /cospan-codex 同时派 2 个 sol 分别审查 webhook/ 与 retry/ 的改动，找出真正的 Bug。
  ```

  <p><img src="assets/cuj-carbon-sol.svg" width="580" alt="Antigravity (carbon) 在输入框发出 /cospan-codex 拆单指令，切入 1 对 2 并发执行：上方主窗口照常跑通本地 vitest 单测，下方 Cospan 并发拉起 2 个 Codex (sol) 终端分别深挖 webhook/ 与 retry/ 并自动合并唤醒摘要"></p>

- <img src="assets/badges/cuj-second-brain.svg" height="18" alt="Second Brain"> **跨家族“第二大脑”多轮切磋方案** _（Codex ⇄ Antigravity）_ — 用 `codex`（`astra`）推进需求时，请独立的 `agy`（`carbon`）会话帮着给 `docs/plan.md` 挑盲点，并直接在同一段上下文里续接追问（`send` → `continue`）崩溃恢复细节，主窗口全程不干等：

  ```text
  $cospan:agy 请 carbon 帮忙看看 docs/plan.md 方案哪里有盲点、有没有更简洁的做法，并继续核实崩溃恢复。
  ```

  <p><img src="assets/cuj-astra-carbon.svg" width="580" alt="Codex (astra) 在输入框发出 $cospan:agy 咨询指令，切入持久会话 #c92f 与 Antigravity (carbon) 第二大脑跨 Turn 1 (send) 与 Turn 2 (continue) 共享记忆往返推演方案与崩溃恢复，主窗口全程不阻塞"></p>

- <img src="assets/badges/cuj-computer-use.svg" height="18" alt="Computer Use"> **把打开真实浏览器测页面的活交给专长端** _（Claude Code → Codex）_ — 主线留在 `claude`（`sonnet`）写代码、跑单测，把“打开本地应用、实际点一遍结账优惠券流程、检查窄屏下按钮有没有遮挡”交给带原生浏览器操控能力的 `codex`（`terra`）：

  ```text
  /cospan:codex 让 terra 打开本地应用，实际走一遍结账优惠券流程并检查界面状态。
  ```

  <p><img src="assets/cuj-claude-terra-zh.gif" width="540" alt="Claude Code (sonnet) 让 Codex (terra) 打开浏览器，在 375px 移动端宽度下实测 SAVE20 并抓出按钮遮挡 Bug"></p>

- <img src="assets/badges/cuj-automation.svg" height="18" alt="Automation"> **定时无人值守的跨家族巡检与自愈** _（定时触发 → `cospan-flow`）_ — 把客户端自带的 Automation、`cron` 或 CI 定时任务指向 [`cospan-flow`](#cospan-flow)，空转时零 Token 退出，有变更时自动跨生态盲审、修复并交叉复核，早上直接收结论：

  ```text
  设置每天凌晨 02:00 的定时巡检任务，运行 /cospan-flow nightly-audit
  ```

  <p><img src="assets/cuj-flow-automation.svg" width="580" alt="在输入框中设置每天 02:00 AM 的 /cospan-flow nightly-audit 定时任务，时间到达 02:00 AM 时顶部时钟自动唤醒休眠的 Flow · nightly-audit，跨 Claude (opus)、Antigravity (neon)、DeepSeek (flash)、Grok (build) 与 Codex (sol) 完成并发巡检、自动修复与交叉复核"></p>

_想替主力旗舰模型省上下文和额度？也可以一句话把扫库和并发核查同时拆给 `agy`（`helium`）、`dsh`（`flash`）或 `grok`（`fast`）；固定重复的多阶段接力则可以直接写成下面的 [`cospan-flow`](#cospan-flow)。_

<a id="cospan-flow"></a>

## <img src="assets/icons/cospan-flow.svg" width="22" height="22" alt=""> cospan-flow：工作流与自动化

各家客户端内置的工作流一般只能调自家模型；`cospan-flow` 不绑定特定宿主或私有 DSL，默认把仓库级工作流写在 `<workspace>/.cospan/flows/<name>/flow.mjs` 随项目进 Git（全局 `~/.cospan/flows/` 仅用于跨仓库的个人通用工具；纯 `.mjs` 零运行时依赖，同目录 `.md` 可直接 `import`），写好后就能从任意客户端或定时任务（`cospan flow <name>`）发起。`cospan/flow` 提供的四个原语直接对应 [_Building Effective Agents_](https://www.anthropic.com/research/building-effective-agents) 里的几类基础工作流模式：

| 原语                            | 说明                                                                                                                                                                                                                                                                                                   |
| :------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`agent(spec, opts)`**         | **Prompt Chaining / Routing / Sectioning**：声明无状态的 `Model × Harness` 单元（支持 `effort`、`readonly`、JSON `schema` 校验重试与 `{ cwd }`）。`.run()` 返回可续接的 `Session`（含 `.continue()`、`.touches()`、`.diff`），直接配合 JS 原生 `await`、`if`、`Promise.all` 串联、分支或并行拆分任务。 |
| **`synthesize(prompt, opts)`**  | **Parallelization (Voting)**：让多个 `agents` 在 `readonly` 下各自独立分析同一问题、互不锚定，再由 `synthesizer` 汇总共识与取舍。                                                                                                                                                                      |
| **`orchestrate(prompt, opts)`** | **Orchestrator-Workers**：由 `lead` 在运行时按需拆解复杂任务，从 `workers` 名册动态并发派发 `0..N` 个子任务，执行完返回 `lead` 自身可继续追问的 `Session`。                                                                                                                                            |
| **`refine(session, opts)`**     | **Evaluator-Optimizer**：由 `evaluator`（独立评审模型或 JS 校验函数）基于轻量 L0 Git 变更清单做审查，未通过时通过 `.continue()` 把修改意见带回原 `session` 迭代修复，直到通过、用完修复轮次或需要外部协助。                                                                                            |

> `/cospan-flow` _“运行 `ship` 修复重试锁边界问题（#20）。”_

![cospan-flow 跨客户端工作流演示：左侧定义一次 ship.mjs 三阶段流水线，Cospan Flow 自动通过 orchestrate() 并行调度 Claude (sonnet)、Antigravity (neon)、DeepSeek (flash) 与 Grok (build)，经 Codex (sol) refine() 审查修复闭环后输出已验证结果](assets/cuj-cospan-flow.svg)

宿主会在后台独立进程跑完整个流程（也可以直接让 AI 帮你写好工作流脚本），不占主对话上下文，跑完自动附带阶段耗时与瓶颈画像（支持通过 `trace.upsertIn(prBody)` 将 Mermaid 执行图直接写入 PR 描述）。Cospan 日常迭代自身的工作流见 [`.cospan/flows/`](.cospan/flows/)。

**想换个模型做评审？** 本仓库的 [`review`](.cospan/flows/review/flow.mjs) 会并行执行两项只读检查。先看默认分工，再按需替换本次运行的代码评审和精简检查所用的模型。

```sh
cospan flow list
cospan flow info review
cospan flow review --param reviewer=codex/astra --param simplifier=agy/helium --prompt "评审工作区改动"
```

编写工作流时，可以用 `export const meta` 导出由字面量组成的配置，方便调用者查看。入口函数收到的 `params` 值均为字符串。声明 `meta.params` 后，传入未声明的参数名会报错。MCP 工具 `cospan_flow` 可用 `info: "review"` 查看详情，或用 `flow: "review"` 搭配 `params` 对象运行。`flow continue` 会沿用启动时传入的参数。

**继续中途暂停或失败的流程**时，运行 `cospan flow continue <flow-id> --prompt "保留现有 API" --wait`（普通失败重试可省略 `--prompt`；若流程停在用完轮次的 `refine()` 阶段，可传 `--extra-rounds N` 或 `--prompt` 追加修复轮次）。编码者与评审者都会收到这项决定，已完成的步骤会在同一流程 ID 下复用保存的会话（请确保其他 JS 副作用可安全重复执行）。若入口脚本已修改或流程已跑完最终阶段，请启动新流程或用 `cospan continue --id <job-id>` 续接子任务。用 `cospan flow trace <flow-id>` 查看完整记录。

`refine()` 会给新评审会话提供原始任务节选，并在每轮附上 `criteria`。JS 评估函数可以从第二个参数读取 `task` 和 `manifest`。满足标准时返回 `pass`，作者能自行修复时返回 `revise`，需要人工决策等外部条件时返回 `blocked`。设置 `allowBlocked: false` 后，只接受 `pass` 和 `revise`。

<details>
<summary>完整示例：串起全部 4 个原语的端到端开发工作流（<code>.cospan/flows/ship/flow.mjs</code>）</summary>

```js
import { agent, synthesize, orchestrate, refine } from 'cospan/flow';
import specPrompt from './spec.md'; // 同目录 .md/.txt 提示词可直接按 UTF-8 字符串 import

export const meta = {
  description: '制定方案、实现功能并评审改动。',
  guidance: '通过 reviewer 选择参与方案分析和最终评审的模型。',
  params: { architect: 'agy/carbon', reviewer: 'codex/sol', lead: 'agy/neon', coder: 'agy/helium' },
};

export default async ({ prompt: taskPrompt, params }) => {
  const architect = agent(params.architect, { effort: 'high', readonly: true });
  const secAuditor = agent(params.reviewer, { effort: 'high', readonly: true });
  const techLead = agent(params.lead, { effort: 'high' });
  const moduleCoder = agent(params.coder, {
    effort: 'high',
    description: 'Implement scoped module edits and unit tests.',
  });

  // 1. Parallelization (Voting)：跨模型独立分析 -> 汇总统一设计方案
  const plan = await synthesize(`${specPrompt}\n\n${taskPrompt}`, {
    agents: [architect, secAuditor],
    synthesizer: architect,
    stage: 'plan',
  });

  // 2. Orchestrator-Workers：lead 运行时动态拆单派发 -> 返回可续接的 Session
  let leadSession = await orchestrate(plan.text, {
    lead: techLead,
    workers: { coder: moduleCoder, explorer: architect },
    stage: 'implement',
  });

  // 3. Evaluator-Optimizer：基于轻量 L0 Git 清单做审查并打回原会话迭代修复
  leadSession = await refine(leadSession, {
    evaluator: secAuditor,
    criteria: 'Follow REVIEW.md.',
    maxRounds: 2,
    stage: 'review',
  });
  if (leadSession.blocked) return leadSession; // 需要外部决策或资源时暂停

  // 4. Prompt Chaining：在同一会话里跑完验证门禁并输出总结
  return await leadSession.continue('Run full test gates and summarize the changes.', {
    stage: 'verify',
  });
};
```

</details>

## 支持的工具与模型

| 客户端                       | 模型家族                 | 调用前缀    | 内置模型简写                                                   | 思考深度（Effort）                                                                           |
| ---------------------------- | ------------------------ | ----------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Antigravity** (`agy`)      | Google · Gemini & Claude | `/cospan-*` | `neon`, `carbon`, `helium`, `hydrogen`, `opus`, `sonnet`       | `low`, `medium`, `high`, `xhigh`（`neon` / `helium` / `hydrogen`）                           |
| **Codex** (`codex`)          | OpenAI · GPT             | `$cospan:*` | `sol`, `terra`, `astra`, `luna`                                | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent`（`astra`） |
| **Claude Code** (`claude`)   | Anthropic · Claude       | `/cospan:*` | `sonnet`, `opus`, `haiku`, `fable`                             | `low`, `medium`, `high`, `xhigh`, `max`                                                      |
| **DeepSeek Harness** (`dsh`) | DeepSeek 及自定义提供商  | `/cospan-*` | `v4.1-flash` / `flash`, `v4-pro` / `pro`, `<provider>/<model>` | `off`, `low`, `high`, `max`                                                                  |
| **Grok Build** (`grok`)      | xAI · Grok               | `/cospan:*` | `build`, `fast`                                                | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`                                   |

_无论采用独立技能还是共享 `delegate` 技能，CLI `--to`、MCP `to` 与 `cospan/flow` 的 `agent(...)` 均接受全部已注册的目标 ID。_

### 扩展客户端（`delegate`）

**已支持** · [Kiro CLI](skills/delegate/references/kiro.md)（`kiro`）

上表中的核心客户端各有独立技能，维护者会定期检查兼容性。[扩展客户端](skills/delegate/SKILL.md)共用一个 `delegate` 技能。在请求中指明客户端，Agent 就会按需读取它的安装、模型、权限和续聊说明。

例如，在 Codex 中输入 `$cospan:delegate 用 Kiro 审查我的改动`。在 Antigravity 中，把前缀换成 `/cospan-delegate` 即可。

如果在运行 `cospan install` 后才安装目标 CLI，请重新执行原来的安装命令并重启宿主，刷新技能列表。

维护者会根据用户反馈尽力跟进扩展客户端的兼容问题。遇到问题请[提交 Issue](https://github.com/keli-wen/cospan/issues/new?template=bug_report.yml)，附上操作系统、宿主、目标 CLI 版本、`cospan doctor --check` 显示的可执行文件来源和最小复现步骤。提交前请先隐去私人路径和密钥。接入新客户端请参考[贡献指南](CONTRIBUTING.md#adding-a-new-target-harness)。

## 底层机制

下面这张时序图展示了一个跨客户端后台任务的完整生命周期：主 Agent 通过 `send` 将任务交给目标 `Model × Harness` 在后台独立运行，随后通过 `wait`（含多任务批量 `WaitAll`）非阻塞等待结果；需要了解进展时通过 `observe` 按需拉取不超过 `8 KiB` 的活动快照，回收干净的结论与改动摘要，必要时直接用 `continue` 恢复同一段原生会话：

[![Cospan 异步委派与渐进式披露生命周期：主 Agent 通过 send 派发后台任务，非阻塞等待，按需 observe 限长快照，并可通过 continue 恢复原会话](assets/integration.png)](assets/integration.svg)

子进程完整的原始事件日志保存在仓库目录外的 `~/.cospan/trajectories/`，避免污染当前工作区。单次等待到期不会中断后台执行，需要停止时通过 `cancel <id>` 清理任务及整个子进程组。

## 与同类方案对比

| 方案类别                   | 代表项目                                     | 与 Cospan 的核心区别                                                                                                                                                            |
| :------------------------- | :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **单向 / 点对点桥接插件**  | `openai/codex-plugin-cc`、`agy-staff`        | 聚焦于单一目标方向（如 Claude Code → Codex，或多宿主 → Antigravity）。Cospan 支持**五端对称互调**，补齐了多任务批量 `WaitAll`、跨 worktree 侧边栏与可编程工作流 `cospan-flow`。 |
| **中心化多端工作台**       | T3 Code、Orca、Multica、AgentsRoom           | 提供独立的桌面 IDE 或任务看板，由人类在新界面里切分支和建会话。Cospan 是**去中心化插件与 CLI**：留在你原本的主力客户端里，由当前主 Agent 按需在后台自主派活。                   |
| **API 反代与模型路由**     | `claude-code-router`、`9router`、CLIProxyAPI | 在同一个外壳里替换底层模型 API，容易损失原生工具链调教与独占能力。Cospan 直接本地调用官方原生无头 CLI，始终保留完整的 **`Model × Harness`**（如 Codex Terra 浏览器控制）。      |
| **手动 Git Worktree 切换** | Shell 脚本、多终端窗口手动复制               | 需要人工来回传话、盯进度与搬运 Diff。Cospan 自动处理非阻塞派发（`send`/`wait`）、限长 `<= 8 KiB` 进度查看（`observe`）以及多阶段闭环（`synthesize`/`orchestrate`/`refine`）。   |

_更详细的架构取舍对比可参考深度介绍文中的 [Appendix：与常见邻近方案的对比](https://lastwhisper.dev/zen-of-harness-engineering/cospan-intro/#appendix)。_

<a id="faq"></a>

## 常见问题（FAQ）

### Claude Code 和 Codex 可以互相调用吗？

可以。Cospan 支持 **Antigravity (`agy`)**、**OpenAI Codex (`codex`)**、**Claude Code (`claude`)**、**DeepSeek Harness (`dsh`)** 与 **Grok Build (`grok`)** 五端双向互调（例如在 Claude Code 里用 `/cospan:codex`，在 Codex 里用 `$cospan:claude` 或 `$cospan:agy`），同时也提供标准 stdio MCP 工具。

### Cospan 和 OpenAI 官方的 Claude Code Codex 插件（`codex-plugin-cc`）有什么区别？

`openai/codex-plugin-cc` 专注于在 Claude Code 内单向调用 Codex 做代码审查与后台任务。Cospan 将跨端委派扩展为**五款工具双向对称互调**（包括从 Codex 反向调用 Claude Code、Antigravity、DeepSeek Harness 与 Grok Build），并提供可编程的跨模型 `.mjs` 工作流（`cospan-flow`）与共享跨 worktree 侧边栏。

### 怎么把 Claude Code、Codex、Antigravity 串成一个工作流？

临时派活直接用 `/cospan-<工具>`；固定重复的多阶段配合（如跨模型方案评审 → 并行开发 → 独立 Review 回炉）可以写成 `.cospan/flows/<name>/flow.mjs`，用 `cospan/flow` 的四个原语（`agent`、`synthesize`、`orchestrate`、`refine`）编排，通过 `cospan flow <name>` 或从任意客户端（Claude Code 与 Grok Build 用 `/cospan:flow`，Codex 用 `$cospan:flow`，Antigravity 与 DSH 用 `/cospan-flow`）后台拉起。

### 需要换 IDE、额外配 API Key 或搭反向代理吗？

不需要。Cospan 是零运行时依赖的本地 Node.js CLI、原生插件和 MCP Server，直接驱动你本机已登录的官方 CLI，复用现有订阅配额，不代理也不中转账号凭据。

### 为什么 Cospan 用的 CLI 版本和终端不一样？

桌面应用和终端的 `PATH` 可能不同。除非你用 `*_BIN` 指定了 CLI 或固定了路径，Cospan 会优先使用宿主 `PATH` 中第一个匹配的 CLI。桌面应用自带的版本可能使用不同的账号或配置，所以即使它的版本更高，Cospan 也不会自动切换过去。

在出现问题的环境里运行 `cospan doctor --check`，查看选中的路径、版本和来源。以 Codex 为例，macOS/Linux 上可用 `command -v codex`、Windows 上可用 `where.exe codex` 对照终端里的路径。要指定 CLI，可将 `CODEX_BIN` 设为完整路径，或[在 `targets.json` 中固定路径](docs/CONFIG.md#wrong-cli-or-unavailable-model)。如果模型仍不可用，请更新选中的 CLI，并确认当前登录的账号有权使用该模型。

### 后台同时跑多个 Agent 会不会撑爆主对话上下文？

不会。后台子进程的完整事件流会写入仓库外的 `~/.cospan/trajectories/`；主对话默认只拿简洁的最终结论，必要时通过 `observe` 拉取不超过 `8 KiB` 的活动快照，`refine()` 评审循环也只基于轻量 L0 Git 变更清单交换信息。

## 路线图

- [ ] **零配置跨端动态组队（`cospan-swarm`）** — 面向开放式复杂目标（`/cospan-swarm`），无需预设固定流程图，让不同 `Model × Harness` 角色随任务排查进展动态加入，通过共享任务与消息板自主协同收敛。
- [ ] **基于 SSH 的跨机对等委派** — 通过短连接 SSH（局域网 / Tailscale）将任务异步投递给另一台机器闭环执行并按需取回结果，无需挂长连接，远端凭据与敏感环境留在本地。
- [ ] **跨客户端编排实测基准（Orchestration Benchmark）** — 构建可复现的实测基准，量化不同 `Model × Harness` 编排拓扑（`synthesize`、`orchestrate`、`refine` 与跨模型家族协作）相比单客户端基线在质量、耗时与成本上的真实收益（延续 [`agy-staff` Bench v1](https://lastwhisper.dev/zen-of-harness-engineering/agy-staff-bench-v1/)）。

## 参考与许可

- **深度介绍** — [cospan: 跨 Coding Agent 的统一编排](https://lastwhisper.dev/zen-of-harness-engineering/cospan-intro/)（[English](https://lastwhisper.dev/en/zen-of-harness-engineering/cospan-intro/)）· 介绍为什么以完整的 `Model × Harness` 为最小编排单位、异步委派与渐进式披露接口设计、日常跨端协作场景及走向 `cospan-flow` 的思考。
- **[`agy-staff`](https://github.com/keli-wen/agy-staff)** — 把 Google Antigravity CLI（`agy`）作为快速帮手和第二大脑接入 Claude Code、Codex、DeepSeek Harness、Pi 与 OpenCode。Cospan 把 `agy-staff` 里率先跑通并做过评测（[Bench v1 技术报告](https://lastwhisper.dev/zen-of-harness-engineering/agy-staff-bench-v1/)）的后台任务与按需查看结果这套机制，进一步推广成了各家工具之间互相派活的通用插件。
- **社区** — [LINUX DO](https://linux.do/)（新的理想型社区，_Where possible begins_），欢迎交流使用经验。
- **许可证** — [MIT](LICENSE) © 2026 Keli Wen · 发布说明见 [`docs/releases/`](docs/releases/) · 架构与工程规范见 [`AGENTS.md`](AGENTS.md)。
