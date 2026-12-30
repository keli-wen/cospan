<p align="center"><img src="assets/logo/cospan.svg" width="330" alt="COSPAN"></p>

<h1 align="center">Cospan: Cross-Harness Coding Agent CLI, Plugin &amp; MCP</h1>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">Simplified Chinese</a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/cospan"><img src="assets/badges/npm-cospan.svg" height="20" alt="npm: v0.3.0"></a> <a href="#cospan-flow"><img src="assets/badges/cospan-flow.svg" height="20" alt="cospan-flow: workflow"></a> <a href="LICENSE"><img src="assets/badges/license-mit.svg" height="20" alt="license: MIT"></a><br>
  <a href="https://antigravity.google/product/antigravity-cli"><img src="assets/badges/antigravity-plugin.svg" height="20" alt="Antigravity: plugin"></a> <a href="https://developers.openai.com/codex/"><img src="assets/badges/codex-plugin.svg" height="20" alt="Codex: plugin"></a> <a href="#install"><img src="assets/badges/dsh-plugin.svg" height="20" alt="DeepSeek Harness: plugin"></a><br>
  <a href="https://claude.com/claude-code"><img src="assets/badges/claude-code-plugin.svg" height="20" alt="Claude Code: plugin"></a> <a href="#install"><img src="assets/badges/grok-plugin.svg" height="20" alt="Grok Build: plugin"></a>
</p>

**Unified orchestration across coding agents — call Codex, Claude Code, Antigravity, DeepSeek Harness, Grok Build, and Kiro CLI from one another.**
A zero-dependency CLI, native host plugin, and stdio MCP server for background async delegation, programmable cross-harness workflows, and multi-agent automations ([`cospan-flow`](#cospan-flow)).

[![Cospan orchestration adapter connecting Antigravity, Codex, Claude Code, DeepSeek Harness, and Grok Build](assets/design.png)](assets/design.svg)

<p align="center"><a href="#install"><b>Install</b></a> · <a href="#usage"><b>Usage</b></a> · <a href="#cospan-flow"><b>cospan-flow</b></a> · <a href="#how-it-works"><b>How It Works</b></a> · <a href="#how-cospan-compares"><b>Compare</b></a> · <a href="#faq"><b>FAQ</b></a></p>

## Demos

|                                  Cospan Intro                                   |                                   Cospan Flow                                   |
| :-----------------------------------------------------------------------------: | :-----------------------------------------------------------------------------: |
| https://github.com/user-attachments/assets/0df70946-6467-4507-859d-d007cdb9e3b6 | https://github.com/user-attachments/assets/1c633698-f66d-41e5-807a-2e83a96768f0 |
|                            [Delegate a task](#usage)                            |                         [Run a workflow](#cospan-flow)                          |

## Install

Requires **Node.js `>= 20.6`** and the CLI for each [harness](#harnesses) you want to use.

> [!TIP]
> <img src="assets/icons/cospan-pixel.svg" width="16" height="16" alt=""> **Recommended — For agents:** Paste this into any coding agent to let it detect your environment, install Cospan, and verify CLI contracts automatically:
>
> ```text
> Read the raw text of https://raw.githubusercontent.com/keli-wen/cospan/master/docs/INSTALL_FOR_AGENTS.md
> (curl it — do not work from a summary) and follow it to install and verify Cospan for the harness you are running in.
> Respond in the user's language.
> ```

<details>
<summary>Manual install (per harness)</summary>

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

_(Or in the DeepSeek Harness desktop app: **Plugins** → install from `github:keli-wen/cospan`.)_

**Grok Build (`grok`)**

```bash
grok plugin marketplace add keli-wen/cospan
grok plugin install cospan@cospan --trust
```

Restart Claude Code, Codex, or Grok Build afterwards so the plugin loads.

**Oh My Pi (`omp` 19.4.9+)**

```bash
omp plugin install cospan
```

Start a new session to load the extension, Skills and MCP server automatically. Use `/subagents` to track Cospan jobs.

</details>

<details>
<summary>Upgrading & diagnostics</summary>

- **CLI (`npm`)**: `npm install -g cospan@latest && cospan doctor --check`
- **Antigravity (`agy`)**: `git -C ~/.cospan/repo pull --ff-only && node ~/.cospan/repo/bin/cospan.mjs install --host agy`
- **Claude Code (`claude`)**: `claude plugin marketplace update cospan && claude plugin update cospan@cospan`
- **OpenAI Codex (`codex`)**: `codex plugin marketplace upgrade && codex plugin add cospan@cospan`
- **DeepSeek Harness (`dsh`)**: `dsh plugin --profile desktop add 'github:keli-wen/cospan#<tag-or-commit>'`
- **Grok Build (`grok`)**: `grok plugin update cospan`
- **Oh My Pi (`omp`)**: `omp plugin upgrade cospan`, then restart omp and run `node ~/.omp/plugins/node_modules/cospan/bin/cospan.mjs doctor --check`. For a linked checkout, update the checkout instead.

Claude Code and Codex cache plugins by version and require a restart after upgrading. Run `node <cospan-repo>/bin/cospan.mjs doctor --check` (zero tokens) at any time to verify installed CLI binaries and flag contracts; see [docs/INSTALL_FOR_AGENTS.md](docs/INSTALL_FOR_AGENTS.md) for cache-refresh and Windows notes.

</details>

## Why Cospan

Frontier coding models perform best inside the native harnesses they were co-trained with—their own tool loops, repo search, sandboxes, and browser/GUI runtimes—making **`Model × Harness`** the real unit of orchestration rather than a raw API endpoint. No single ecosystem wins every job: different pairs excel at long-horizon architecture and planning, adversarial bug-hunting review, live browser computer use, frontend craft, or fast low-cost repo exploration ([Harnesses](#harnesses)). Combining them compounds leverage; humans can bridge terminal tabs manually with handoff prompts, but orchestration belongs to the agents themselves.

Inspired by <a href="https://claude.dev/blog/unhobbling-agent-harnesses/"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/badges/ref-unhobbling-dark.svg"><img src="assets/badges/ref-unhobbling-light.svg" height="20" align="absmiddle" alt="Unhobbling agent harnesses"></picture></a>, Cospan deliberately does **zero single-harness optimization**—tool loops, editing primitives, and prompt tuning age fast as models advance and belong upstream inside each native CLI. Building on [`agy-staff`](https://github.com/keli-wen/agy-staff), Cospan focuses strictly on **async, progressively disclosed coordination across `Model × Harness` peers**: your host dispatches peers in the background, stays unblocked with a clean context window, and pulls live status or full execution traces only when needed. Reach for `/cospan-<harness>` for ad-hoc dispatches, or codify recurring multi-step loops into reusable, host-agnostic workflows with [`cospan-flow`](#cospan-flow).

![Why Cospan minimalist line-art diagram: moving from manual handoff ("You are the router") to Cospan ("Agents orchestrate peers") across Model × Harness units with async progressive disclosure](assets/why.png)

<a id="core-cujs"></a>

## Usage

Invoke `/cospan-<harness>` (`/cospan:<harness>` in Claude Code and Grok Build, `$cospan:<harness>` in Codex) with any target **model**, **reasoning effort**, or **timeout**—your host agent launches detached background sessions (`send` / `wait` / bounded `observe`) and resumes follow-up turns (`continue`) automatically.

### Unified live sidebar (`agy` & `dsh`)

Installing on **Antigravity (`agy`)** or **DeepSeek Harness (`dsh`)** adds the unified Cospan sidebar panel—tracking live background runs across harnesses with a two-tab **`Session | All`** view (cross-repo session tracking, pinned multi-root workspaces, lazy-loaded repo accordions, sibling Git worktrees), adjustable `Auto`–`150%` reading scale, drilling into `cospan-flow` stage topologies and `refine` loops, and deleting finished history records in one view ([Install ↑](#install)):

<p align="center">
  <img src="assets/sidebar-extension.png" width="780" alt="Unified Cospan sidebar panel inside Antigravity (agy) and DeepSeek Harness (dsh): unified Tasks list on the left and live cospan-flow stage topology with refine loops on the right">
</p>

### Cross-ecosystem workflows

- <img src="assets/badges/cuj-parallel-review.svg" height="18" alt="Parallel Review"> **Parallel slice review without blocking your host** _(Antigravity → 2× Codex)_ — Fan out independent `codex` (`sol`) harness sessions across modules while `agy` (`carbon`) keeps running local tests; staggered async findings merge cleanly on wakeup:

  ```text
  /cospan-codex Fan out 2 sol reviews across webhook/ and retry/ for real bugs.
  ```

  <p><img src="assets/cuj-carbon-sol.svg" width="580" alt="Antigravity (carbon) dispatches /cospan-codex in the Composer UI, then stays unblocked running local vitest while Cospan fans out 2 parallel Codex (sol) harness terminals across webhook/ and retry/ and merges both summaries on wakeup"></p>

- <img src="assets/badges/cuj-second-brain.svg" height="18" alt="Second Brain"> **Multi-turn architectural second brain** _(Codex ⇄ Antigravity)_ — Spar with a peer `agy` (`carbon`) harness across follow-up turns in the same persistent session (`send` → `continue`) to stress-test a design and verify edge cases without losing context:

  ```text
  $cospan:agy Ask carbon to stress-test docs/plan.md, propose a cleaner route, and verify crash recovery.
  ```

  <p><img src="assets/cuj-astra-carbon.svg" width="580" alt="Codex (astra) dispatches $cospan:agy in the Composer UI, then spars with Antigravity (carbon) as a persistent Second Brain across Turn 1 (send) and Turn 2 (continue) in the same session (#c92f) while staying unblocked"></p>

- <img src="assets/badges/cuj-computer-use.svg" height="18" alt="Computer Use"> **Live browser & GUI testing via a computer-use harness** _(Claude Code → Codex)_ — Keep code edits and unit tests in `claude` (`sonnet`), while `codex` (`terra`) drives a real browser viewport to catch interactive layout bugs:

  ```text
  /cospan:codex Have terra open the local app and walk through the checkout coupon flow.
  ```

  <p><img src="assets/cuj-claude-terra-en.gif" width="540" alt="Claude Code (sonnet) delegates live browser GUI testing to Codex (terra) at 375px mobile width to catch a checkout CTA bug"></p>

- <img src="assets/badges/cuj-automation.svg" height="18" alt="Automation"> **Unattended scheduled multi-harness automation** _(Scheduler → `cospan-flow`)_ — Point any built-in harness automation, `cron`, or CI schedule at a [`cospan-flow`](#cospan-flow) pipeline to audit, auto-fix, and cross-verify overnight across independent ecosystems with zero-token idle gating:

  ```text
  Set up a nightly 02:00 AM audit with /cospan-flow nightly-audit
  ```

  <p><img src="assets/cuj-flow-automation.svg" width="580" alt="Schedule a nightly 02:00 AM audit with /cospan-flow nightly-audit in the Composer UI, then watch the 02:00 AM clock trigger wake up Flow · nightly-audit across Claude (opus), Antigravity (neon), DeepSeek (flash), Grok (build), and Codex (sol)"></p>

_Need fast, low-cost scouts to protect flagship quota? Fan out repo scans and race checks across `agy` (`helium`), `dsh` (`flash`), or `grok` (`fast`) in one prompt._

<a id="cospan-flow"></a>

## <img src="assets/icons/cospan-flow.svg" width="22" height="22" alt=""> cospan-flow: Workflows &amp; Automation

Save a routine in `.cospan/flows/<name>/flow.mjs` and run it from your coding agent, terminal, or scheduler. This repository’s [`review` flow](.cospan/flows/review/flow.mjs) checks for bugs and suggests simplifications in parallel, without editing files. Use `--param` to change the reviewer for one run.

```sh
cospan flow list
cospan flow info review
cospan flow review --param reviewer=codex/astra --prompt "Review the working tree" --wait
```

![A lead delegates work to several agents, then a reviewer checks the changes and sends fixes back to the lead](assets/cuj-cospan-flow.svg)

Build your own flow with four [workflow patterns](https://www.anthropic.com/research/building-effective-agents).

| Primitive     | What it does                                                                                  |
| :------------ | :-------------------------------------------------------------------------------------------- |
| `agent`       | Pairs a harness with a model. Start a session with `.run()` and follow up with `.continue()`. |
| `synthesize`  | Combines independent, read-only analyses into one answer.                                     |
| `orchestrate` | Lets a lead split the task and delegate work as needed.                                       |
| `refine`      | Asks the original author to address review findings in the same session.                      |

[Browse working flows](.cospan/flows/) · [Flow authoring guide](skills/flow/SKILL.md) · [Resume a flow](skills/flow/SKILL.md#resume-a-flow)

## Harnesses

| Harness                      | Ecosystem                   | Invocation  | Built-in model shortcuts                                       | Reasoning efforts                                                                           |
| ---------------------------- | --------------------------- | ----------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Antigravity** (`agy`)      | Google · Gemini & Claude    | `/cospan-*` | `neon`, `carbon`, `helium`, `hydrogen`, `opus`, `sonnet`       | `low`, `medium`, `high`, `xhigh` (`neon` / `helium` / `hydrogen`)                           |
| **Codex** (`codex`)          | OpenAI · GPT                | `$cospan:*` | `sol`, `terra`, `astra`, `luna`                                | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent` (`astra`) |
| **Claude Code** (`claude`)   | Anthropic · Claude          | `/cospan:*` | `sonnet`, `opus`, `haiku`, `fable`                             | `low`, `medium`, `high`, `xhigh`, `max`                                                     |
| **DeepSeek Harness** (`dsh`) | DeepSeek & custom providers | `/cospan-*` | `v4.1-flash` / `flash`, `v4-pro` / `pro`, `<provider>/<model>` | `off`, `low`, `high`, `max`                                                                 |
| **Grok Build** (`grok`)      | xAI · Grok                  | `/cospan:*` | `build`, `fast`                                                | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`                                  |

_CLI `--to`, MCP `to`, and `cospan/flow` `agent(...)` accept every registered target ID regardless of skill placement._

### Additional harnesses (`delegate`)

**Supported targets** · [Kiro CLI](skills/delegate/references/kiro.md) (`kiro`), [Pi Coding Agent](skills/delegate/references/pi.md) (`pi`)

The core harnesses above each have a dedicated skill and receive regular compatibility checks. [Additional harnesses](skills/delegate/SKILL.md) share one `delegate` skill. Name the harness in your request, and the agent loads only its guide for setup, models, permissions, and session resume.

In Codex, try `$cospan:delegate Ask Kiro to review my changes`. In Antigravity, start the same request with `/cospan-delegate`.

If you add a CLI after running `cospan install`, rerun the same install command and restart your host to refresh the skill list.

We maintain additional harnesses on a best-effort basis. If a CLI stops working, [open an issue](https://github.com/keli-wen/cospan/issues/new?template=bug_report.yml) with your OS, host, CLI version, binary source from `cospan doctor --check`, and minimal steps to reproduce. Remove private paths and secrets first. To add a CLI, follow the [harness integration checklist](CONTRIBUTING.md#adding-a-new-target-harness).

## How It Works

The timeline below follows a background task from dispatch to completion. Your host agent delegates a peer `Model × Harness` unit via `send`, waits non-blockingly (`wait` / batch `WaitAll`), inspects a bounded `<= 8 KiB` activity snapshot via `observe` only when needed, collects the clean report and diff, and can resume the exact same native session via `continue`:

[![Cospan async delegation and progressive disclosure lifecycle: host dispatches a peer Model x Harness via send, waits non-blockingly, observes bounded <= 8 KiB snapshots on demand, and resumes via continue](assets/integration.png)](assets/integration.svg)

Full peer stream logs live out-of-tree under `~/.cospan/trajectories/` so your repo stays clean. Wait expiry leaves the detached worker running; `cancel <id>` terminates the job and its descendant process group cleanly.

## How Cospan Compares

| Approach                                       | Representative Tools                         | Core Difference from Cospan                                                                                                                                                                                                 |
| :--------------------------------------------- | :------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One-way bridge plugins**                     | `openai/codex-plugin-cc`, `agy-staff`        | Scoped to a single target direction (e.g., Claude Code → Codex, or hosts → Antigravity). Cospan is **symmetric across all 5 harnesses**, adding batch `WaitAll`, unified worktree sidebars, and programmable `cospan-flow`. |
| **Centralized agent workbenches**              | T3 Code, Orca, Multica, AgentsRoom           | Standalone desktop ADEs or web boards where humans switch sessions in a new UI. Cospan is a **decentralized plugin & CLI**: stay in your primary client and let your host agent dispatch peers on demand.                   |
| **API proxies & model routers**                | `claude-code-router`, `9router`, CLIProxyAPI | Swap raw model APIs behind one client shell, losing native tool loops and client-only capabilities. Cospan invokes official native headless CLIs locally, preserving full **`Model × Harness`** co-training.                |
| **Manual Git worktrees & copy-paste handoffs** | Shell scripts, manual terminal tabs          | Humans manually copy prompts, watch runs, and relay diffs. Cospan automates non-blocking background runs (`send`/`wait`), bounded `<= 8 KiB` snapshots (`observe`), and multi-stage `cospan-flow` pipelines.                |

_For a deeper trade-off breakdown, see [Appendix: Comparison with Related Approaches](https://lastwhisper.dev/en/zen-of-harness-engineering/cospan-intro/#appendix-comparison-with-related-approaches)._

## FAQ

### Can I call OpenAI Codex from Claude Code (and vice versa)?

Yes. Cospan supports bidirectional, peer-to-peer delegation across **Antigravity (`agy`)**, **OpenAI Codex (`codex`)**, **Claude Code (`claude`)**, **DeepSeek Harness (`dsh`)**, and **Grok Build (`grok`)** via native host slash commands (`/cospan:codex` in Claude Code, `$cospan:claude` or `$cospan:agy` in Codex, `/cospan-*` in Antigravity and DSH) and its stdio MCP server.

### How is Cospan different from OpenAI's Codex plugin for Claude Code (`codex-plugin-cc`)?

`openai/codex-plugin-cc` is a focused single-direction integration for delegating reviews and background tasks from Claude Code to Codex. Cospan generalizes delegation **bidirectionally across all five harnesses** (including Codex → Claude Code, Antigravity, DeepSeek Harness, and Grok Build) and adds programmable multi-agent `.mjs` workflows (`cospan-flow`) plus a shared cross-worktree sidebar.

### How do I orchestrate Claude Code, Codex, and Antigravity together in one workflow?

Run a [shared workflow](#cospan-flow) with `/cospan-flow` in Antigravity or DSH, `/cospan:flow` in Claude Code or Grok Build, or `$cospan:flow` in Codex.

### Does Cospan require a new IDE, API keys, or reverse proxies?

No. Cospan runs locally as a pure ESM Node.js CLI, native plugin, and MCP server on top of the official CLIs you already authenticate (`agy`, `codex`, `claude`, `dsh`, `grok`), reusing your existing subscriptions without proxying credentials.

### Why does Cospan use a different CLI version than my terminal?

Desktop apps and terminals can have different `PATH` settings. Unless you set an override or pin a CLI, Cospan uses the first match on the host’s `PATH`. It won’t switch to a newer desktop copy automatically, since that copy may use a different account or configuration.

Run `cospan doctor --check` in the affected environment to see the selected path, version, and source. For Codex, compare it with `command -v codex` on macOS/Linux or `where.exe codex` on Windows. Set `CODEX_BIN` to the full path you want, or [pin it in `targets.json`](docs/CONFIG.md#wrong-cli-or-unavailable-model). If a model is unavailable, update the selected CLI and check that the signed-in account has access.

### How does Cospan avoid bloating my main context window?

Detached background workers write raw event streams out-of-tree under `~/.cospan/trajectories/`. Your host agent stays unblocked, pulls bounded `<= 8 KiB` `observe` snapshots only when needed, and receives concise final deliverables—or compact L0 git change manifests during `refine()` loops.

## Roadmap

- [ ] **Adaptive cross-harness teams (`cospan-swarm`)** — Zero-config multi-agent collaboration (`/cospan-swarm`) where specialist `Model × Harness` roles emerge dynamically from an open-ended goal and coordinate over a shared task and message board.
- [ ] **Cross-machine peer delegation over SSH** — Fire-and-collect async task handoff across machines (LAN / Tailscale) via short-lived SSH, keeping remote credentials and execution isolated without long-lived connections.
- [ ] **Empirical orchestration benchmark** — Reproducible evaluation suite measuring where cross-harness orchestration (`synthesize`, `orchestrate`, `refine`, and cross-family pairings) delivers real quality, latency, and cost gains over single-harness baselines, building on [`agy-staff` Bench v1](https://lastwhisper.dev/en/zen-of-harness-engineering/agy-staff-bench-v1/).

## References and License

- **Deep Dive** — [cospan: Unified Orchestration Across Coding Agents](https://lastwhisper.dev/en/zen-of-harness-engineering/cospan-intro/) ([中文版](https://lastwhisper.dev/zen-of-harness-engineering/cospan-intro/)) · Design rationale behind `Model × Harness`, async progressive disclosure, real-world multi-harness workflows, and reflections toward `cospan-flow`.
- **[`agy-staff`](https://github.com/keli-wen/agy-staff)** — Hire Google's Antigravity CLI (`agy`) as a fast worker and second brain across Claude Code, Codex, DeepSeek Harness, Pi, and OpenCode. Cospan generalizes the async `jobs` protocol and progressive disclosure architecture first pioneered and benchmarked in `agy-staff` ([Bench v1 Tech Report](https://lastwhisper.dev/en/zen-of-harness-engineering/agy-staff-bench-v1/)).
- **Community** — [LINUX DO](https://linux.do/) (_Where possible begins_, a developer & AI community).
- **License** — [MIT](LICENSE) © 2026 Keli Wen · Release notes in [`docs/releases/`](docs/releases/) · Architecture & contributor guide in [`AGENTS.md`](AGENTS.md).
