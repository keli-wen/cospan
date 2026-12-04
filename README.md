<p align="center"><img src="assets/logo/acw.svg" width="330" alt="AXISCROSSWEAVE"></p>

<h1 align="center">AxisCrossWeave: Cross-Harness Coding Agent CLI, Plugin &amp; MCP</h1>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">Simplified Chinese</a></p>

> **About the name** — **AxisCrossWeave** is the English rendering of 合纵连横 (_Vertical and Horizontal Alliances_): **axis** + **cross** + **weave**, for weaving peer coding-agent CLIs across both axes. This project is a fork of [keli-wen/cospan](https://github.com/keli-wen/cospan) with an added Cursor harness driver, and is **fully rebranded under the `acw` prefix**: CLI `acw`, config directory `~/.acw/`, `ACW_*` environment variables, `acw_*` MCP tools, `/acw:*` slash commands, and `acw@acw` plugin IDs. It is therefore **no longer compatible with the upstream ecosystem** — install from this fork, and note that existing `~/.cospan/` configs are not migrated automatically (copy them to `~/.acw/` or set `ACW_HOME`). Upstream links that remain are attribution or historical release records only.

<p align="center">
  <a href="https://antigravity.google/product/antigravity-cli"><img src="assets/badges/antigravity-plugin.svg" height="20" alt="Antigravity: plugin"></a> <a href="https://developers.openai.com/codex/"><img src="assets/badges/codex-plugin.svg" height="20" alt="Codex: plugin"></a> <a href="#install"><img src="assets/badges/dsh-plugin.svg" height="20" alt="DeepSeek Harness: plugin"></a><br>
  <a href="https://claude.com/claude-code"><img src="assets/badges/claude-code-plugin.svg" height="20" alt="Claude Code: plugin"></a> <a href="#install"><img src="assets/badges/grok-plugin.svg" height="20" alt="Grok Build: plugin"></a><br>
  <a href="#acw-flow"><img src="assets/badges/acw-flow.svg" height="20" alt="acw-flow: workflow"></a> <a href="LICENSE"><img src="assets/badges/license-mit.svg" height="20" alt="license: MIT"></a>
</p>

**Unified orchestration across coding agents — call Codex, Claude Code, Antigravity, DeepSeek Harness, and Grok Build from one another.**
A zero-dependency CLI, native host plugin, and stdio MCP server for background async delegation and programmable cross-harness workflows ([`acw-flow`](#acw-flow)).

[![AxisCrossWeave orchestration adapter connecting Antigravity, Codex, Claude Code, and DeepSeek Harness](assets/design.png)](assets/design.svg)

<p align="center"><a href="#install"><b>Install</b></a> · <a href="#core-cujs"><b>Core CUJs</b></a> · <a href="#acw-flow"><b>acw-flow</b></a> · <a href="#how-it-works"><b>How It Works</b></a> · <a href="#how-axiscrossweave-compares"><b>Compare</b></a> · <a href="#faq"><b>FAQ</b></a></p>

## 40s Demo

https://github.com/user-attachments/assets/f51a33fc-486c-479c-95d5-3cf35a1aeab1

## Why AxisCrossWeave

Frontier coding models perform best inside the native harnesses they were co-trained with—so the real unit of orchestration is **`Model × Harness`**, and different ecosystems bring distinct strengths: **Gemini 4 Carbon** (`agy`) for architecture and planning, **GPT-6.2-Sol** (`codex`) for deep bug-hunting review, **GPT-6.1-Terra** (`codex`) for live GUI and browser computer use, and **Claude** (`claude`) for frontend craft. Combining them unlocks massive leverage; humans can bridge harnesses manually with handoff prompts today, but orchestration belongs to the agents themselves.

Inspired and battle-tested by [`agy-staff`](https://github.com/keli-wen/agy-staff), AxisCrossWeave turns cross-harness delegation into an **async, progressively disclosed protocol** behind one unified adapter: your host dispatches peer `Model × Harness` units in the background, stays unblocked with a clean context window, and pulls live status or full execution traces only when needed. Reach for `/acw-<harness>` for ad-hoc dispatches, or codify recurring multi-step loops into reusable, host-agnostic workflows with [`acw-flow`](#acw-flow).

![Why AxisCrossWeave minimalist line-art diagram: moving from manual handoff ("You are the router") to AxisCrossWeave ("Agents orchestrate peers") across Model × Harness units with async progressive disclosure](assets/why.png)

## Core CUJs

### Basic dispatch: one command, zero plumbing

Invoke `/acw-<harness>` (or `/acw:<harness>` in Claude Code, `$acw:<harness>` in Codex) and specify any target **model**, **reasoning effort**, or **timeout** right in your prompt:

```text
/acw-codex Use sol (high effort, 20m timeout) to review src/webhook/ and flag real edge cases.
```

> [!TIP]
> **Handled automatically under the hood (no need to manage this yourself):** Your host agent autonomously frames context (inline text or `--prompt-file`), launches a detached background session (`send`), monitors progress non-blockingly (`wait` / bounded `observe`, inspecting full trajectory logs only if needed), and collects the result—or resumes the same session (`continue`) for follow-up turns.

### Unified live sidebar (`agy` & `dsh`)

Installing on **Antigravity (`agy`)** or **DeepSeek Harness (`dsh`)** adds the unified AxisCrossWeave sidebar panel—tracking live background runs across all connected harnesses, inspecting Q&A outputs, and aggregating sibling Git worktrees (`wt:*`) in one view ([Install ↓](#install)):

<p align="center">
  <img src="assets/sidebar-extension.png" width="420" alt="Unified AxisCrossWeave sidebar panel inside Antigravity (agy) and DeepSeek Harness (dsh) tracking Codex, Claude Code, Antigravity worktree, and DeepSeek Harness tasks">
</p>

### Cross-ecosystem workflows

- <img src="assets/badges/cuj-parallel-review.svg" height="18" alt="Parallel Review"> **Fan out 2× Sol slice reviews from Carbon** _(Antigravity → 2× Codex)_ — Split deep code reviews across modules without blocking local tests; staggered async results merge cleanly on wakeup:

  > `/acw-codex` _"Fan out 2 `sol` reviews across `webhook/` and `retry/` for real bugs."_

  ![Gemini 4 Carbon uses 2 GPT-6.2-Sol reviewers to audit webhook/ & retry/ in parallel without blocking](assets/cuj-carbon-sol.svg)

- <img src="assets/badges/cuj-second-brain.svg" height="18" alt="Second Brain"> **Multi-turn Carbon second brain for Astra** _(Codex ⇄ Antigravity)_ — Stress-test migration plans against a second model family and follow up in the same session while staying unblocked locally:

  > `$acw:agy` _"Ask `carbon` to stress-test `docs/plan.md`, propose a cleaner route, and verify crash recovery."_

  ![GPT-6.2-Astra consults Gemini 4 Carbon across 2 turns to stress-test docs/plan.md & verify crash safety](assets/cuj-astra-carbon.svg)

- <img src="assets/badges/cuj-computer-use.svg" height="18" alt="Computer Use"> **Live browser & GUI testing via Terra** _(Claude Code → Codex)_ — Keep code and unit-test orchestration in **Claude Sonnet**, while **GPT-6.1-Terra** drives the live browser to catch layout bugs:

  > `/acw:codex` _"Have `terra` open the local app and walk through the checkout coupon flow."_

  <img src="assets/cuj-claude-terra-en.gif" width="540" alt="Claude Sonnet uses GPT-6.1-Terra to drive the browser GUI, test SAVE20 at 375px, and catch a mobile CTA bug">

<details>
<summary>More workflows (quota offloading & multi-stage research pipeline)</summary>

- <img src="assets/badges/cuj-fast-sidecars.svg" height="18" alt="Fast Sidecars"> **Offload repo scans & race checks to protect Fable quota** _(Claude Code → Antigravity + DeepSeek Harness)_ — Save scarce flagship context and quota by delegating repo surveys and concurrency checks simultaneously:

  > _"Map auth token refresh with `hydrogen` and verify 401 race conditions with `v4.1-flash`."_

  ![Claude Fable offloads auth mapping to Gemini 4 Hydrogen & race checks to DeepSeek V4.1 Flash in parallel](assets/cuj-fanout-sidecars.svg)

- <img src="assets/badges/cuj-full-pipeline.svg" height="18" alt="Full Pipeline"> **End-to-end research & review pipeline from Carbon** _(Antigravity ⇄ Codex + ×N Antigravity)_ — Drive a full plan → gate → bulk experiment → final audit → fix pass loop across **Astra**, **Hydrogen ×N**, and **Sol**:

  > _"Have `astra` review my spec, fan out `hydrogen` across all experiment configs, audit with `sol`, and send `sol`'s fixes back to `hydrogen` for one final pass."_

  ![Carbon (host) plans with Astra, fans out Hydrogen ×N, audits via Sol, and passes fixes to Hydrogen](assets/cuj-research-pipeline.svg)

</details>

<a id="acw-flow"></a>

## <img src="assets/icons/acw-flow.svg" width="22" height="22" alt=""> acw-flow

Unlike vendor-locked workflows tied to a single coding app or proprietary DSL, `acw-flow` is an open, cross-harness workflow layer: write a routine once in `.acw/flows/<name>/flow.mjs` (or `~/.acw/flows/`, plain `.mjs` with native `.md` prompt imports and zero runtime dependencies), trigger it from any host, and compose across any `Model × Harness` using four primitives mapped to foundational [effective agent workflow patterns](https://www.anthropic.com/research/building-effective-agents):

| Primitive                       | What it does                                                                                                                                                                                                                                                                   |
| :------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`agent(spec, opts)`**         | **Prompt chaining, routing & sectioning** — stateless `Model × Harness` unit (`effort`, `readonly`, JSON `schema` self-repair, `{ cwd }`). `.run()` returns a resumable `Session` (`.continue()`, `.touches()`, `.diff`) composed with plain `await`, `if`, and `Promise.all`. |
| **`synthesize(prompt, opts)`**  | **Parallelization (voting)** — runs diverse `agents` independently in parallel (`readonly`) without anchoring each other, then merges consensus and trade-offs via `synthesizer`.                                                                                              |
| **`orchestrate(prompt, opts)`** | **Orchestrator-workers** — a central `lead` dynamically breaks down open-ended tasks at runtime, delegates `0..N` parallel subtasks across `workers`, and returns `lead`'s resumable `Session`.                                                                                |
| **`refine(session, opts)`**     | **Evaluator-optimizer** — iterative loop where `evaluator` (agent or JS fn) audits L0 git manifests and feeds rework back into the generator's `session` via `.continue()` until `pass` or P0 `blocked`.                                                                       |

> `/acw-flow` _"Run `dev` to fix retry lock bounds (#20)."_

![Animated acw-flow demo: launch dev/flow.mjs detached from your coding app across Gemini 4 Neon (high) and GPT-6.2-Sol (high), rendering a proportional swimlane trace and stage bottleneck profile](assets/cuj-acw-flow.svg)

Your host agent runs the workflow detached out-of-process (or can author a new flow for you), keeps your context window clean, and profiles stage bottlenecks automatically (with optional PR-ready Mermaid traces via `trace.upsertIn(prBody)`). See [`.acw/flows/review/flow.mjs`](.acw/flows/review/flow.mjs) for this repo's live parallel review + simplify flow.

<details>
<summary>Full example: end-to-end feature workflow composing all 4 primitives (<code>.acw/flows/ship/flow.mjs</code>)</summary>

```js
import { agent, synthesize, orchestrate, refine } from 'acw/flow';
import specPrompt from './spec.md'; // colocated .md/.txt files import directly as UTF-8 strings

const architect = agent('agy/gemini-4-carbon', { effort: 'high', readonly: true });
const secAuditor = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true });
const techLead = agent('agy/gemini-4-neon', { effort: 'high' });
const moduleCoder = agent('agy/gemini-4-hydrogen', {
  effort: 'high',
  description: 'Implement scoped module edits and unit tests.',
});

export default async ({ prompt: taskPrompt }) => {
  // 1. Parallelization (voting): unanchored multi-model analysis -> unified plan
  const plan = await synthesize(`${specPrompt}\n\n${taskPrompt}`, {
    agents: [architect, secAuditor],
    synthesizer: architect,
    stage: 'plan',
  });

  // 2. Orchestrator-workers: central lead dynamically delegates to workers -> resumable Session
  let leadSession = await orchestrate(plan.text, {
    lead: techLead,
    workers: { coder: moduleCoder, explorer: architect },
    stage: 'implement',
  });

  // 3. Evaluator-optimizer: iterative audit & rework over compact L0 git manifests
  leadSession = await refine(leadSession, {
    evaluator: secAuditor,
    criteria: 'Follow REVIEW.md. Flag real bugs and race conditions only.',
    maxRounds: 2,
    stage: 'review',
  });
  if (leadSession.blocked) return leadSession; // halt only on true P0 blockers

  // 4. Prompt chaining: resume the same lead session to run gates & summarize
  return await leadSession.continue('Run full test gates and summarize the changes.', {
    stage: 'verify',
  });
};
```

</details>

## Install

Requires **Node.js `>= 20.6`** plus whichever coding agent CLIs you want to connect (`agy`, `claude`, `codex`, `dsh`, `grok`, `cursor-agent`).

> [!TIP]
> <img src="assets/icons/acw-pixel.svg" width="16" height="16" alt=""> **Recommended — For agents:** Paste this into any coding agent to let it detect your environment, install AxisCrossWeave, and verify CLI contracts automatically:
>
> ```text
> Read the raw text of https://raw.githubusercontent.com/maplebluewei/cospan/master/docs/INSTALL_FOR_AGENTS.md
> (curl it — do not work from a summary) and follow it to install and verify AxisCrossWeave for the harness you are running in.
> Respond in the user's language.
> ```

<details>
<summary>Manual install (per harness)</summary>

**Antigravity (`agy`)**

```bash
git clone https://github.com/maplebluewei/cospan.git ~/.acw/repo
node ~/.acw/repo/bin/acw.mjs install --host agy
```

**Claude Code (`claude`)**

```bash
claude plugin marketplace add maplebluewei/cospan
claude plugin install acw@acw
```

**OpenAI Codex (`codex`)**

```bash
codex plugin marketplace add https://github.com/maplebluewei/cospan
codex plugin add acw@acw
```

**DeepSeek Harness (`dsh`)**

```bash
dsh plugin --profile desktop add github:maplebluewei/cospan
```

_(Or in the DeepSeek Harness desktop app: **Plugins** → install from `github:maplebluewei/cospan`.)_

**Grok Build (`grok`)**

```bash
grok plugin marketplace add maplebluewei/cospan
grok plugin install acw@acw --trust
```

**Cursor Agent CLI (`cursor-agent` / `agent`)** — target only (delegation destination, not a plugin host):

```bash
curl https://cursor.com/install -fsS | bash
agent login            # or export CURSOR_API_KEY=...
agent --version
```

Any installed AxisCrossWeave host (Claude Code, Codex, Antigravity, DeepSeek Harness, Grok Build, or the stdio MCP server) can then dispatch to it with `send --to cursor`. Restart Claude Code, Codex, or Grok Build afterwards so the plugin loads.

</details>

<details>
<summary>Upgrading & diagnostics</summary>

- **Antigravity (`agy`)**: `git -C ~/.acw/repo pull --ff-only && node ~/.acw/repo/bin/acw.mjs install --host agy`
- **Claude Code (`claude`)**: `claude plugin marketplace update acw && claude plugin update acw@acw`
- **OpenAI Codex (`codex`)**: `codex plugin marketplace upgrade && codex plugin add acw@acw`
- **DeepSeek Harness (`dsh`)**: `dsh plugin --profile desktop add 'github:maplebluewei/cospan#<tag-or-commit>'`
- **Grok Build (`grok`)**: `grok plugin update acw`

Claude Code and Codex cache plugins by version and require a restart after upgrading. Run `node <acw-repo>/bin/acw.mjs doctor --check` (zero tokens) at any time to verify installed CLI binaries and flag contracts; see [docs/INSTALL_FOR_AGENTS.md](docs/INSTALL_FOR_AGENTS.md) for cache-refresh and Windows notes.

</details>

## Harnesses

| Harness                         | Ecosystem                   | Invocation | Built-in model shortcuts                                       |
| ------------------------------- | --------------------------- | ---------- | -------------------------------------------------------------- |
| **Antigravity** (`agy`)         | Google · Gemini & Claude    | `/acw-*`   | `neon`, `carbon`, `hydrogen`, `opus`, `sonnet`                 |
| **Codex** (`codex`)             | OpenAI · GPT                | `$acw:*`   | `sol`, `terra`, `astra`, `luna`                                |
| **Claude Code** (`claude`)      | Anthropic · Claude          | `/acw:*`   | `sonnet`, `opus`, `haiku`, `fable`                             |
| **DeepSeek Harness** (`dsh`)    | DeepSeek & custom providers | `/acw-*`   | `v4.1-flash` / `flash`, `v4-pro` / `pro`, `<provider>/<model>` |
| **Grok Build** (`grok`)         | xAI · Grok                  | `/acw:*`   | `build`, `fast`                                                |
| **Cursor Agent CLI** (`cursor`) | Cursor · multi-provider     | `/acw:*`   | `auto` (inherit) / full model IDs                              |

Cursor has no built-in model aliases and no `--effort` flag: `auto` keeps the account default (no `--model` emitted), full IDs come from `agent models`, and custom aliases can be added under `mappings.cursor` in `~/.acw/config.json`. Read-only delegation uses `--mode ask` (plain `-p` can still write files).

_More harnesses are on the way—AxisCrossWeave's driver layer is designed to plug in additional coding agent CLIs cleanly._

## How It Works

The timeline below follows a background task from dispatch to completion. Your host agent delegates a peer `Model × Harness` unit via `send`, waits non-blockingly (`wait` / batch `WaitAll`), inspects a bounded `<= 8 KiB` activity snapshot via `observe` only when needed, collects the clean report and diff, and can resume the exact same native session via `continue`:

[![AxisCrossWeave async delegation and progressive disclosure lifecycle: host dispatches a peer Model x Harness via send, waits non-blockingly, observes bounded <= 8 KiB snapshots on demand, and resumes via continue](assets/integration.png)](assets/integration.svg)

Full peer stream logs live out-of-tree under `~/.acw/trajectories/` so your repo stays clean. Wait expiry leaves the detached worker running; `cancel <id>` terminates the job and its descendant process group cleanly.

## How AxisCrossWeave Compares

| Approach                                       | Representative Tools                         | Core Difference from AxisCrossWeave                                                                                                                                                                                  |
| :--------------------------------------------- | :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One-way bridge plugins**                     | `openai/codex-plugin-cc`, `agy-staff`        | Scoped to calling a single peer from one host (e.g., Claude Code → Codex). AxisCrossWeave is **symmetric across all 5 harnesses**, adding batch `WaitAll`, unified worktree sidebars, and programmable `acw-flow`.   |
| **Centralized agent workbenches**              | T3 Code, Orca, Multica, AgentsRoom           | Standalone desktop ADEs or web boards where humans switch sessions in a new UI. AxisCrossWeave is a **decentralized plugin & CLI**: stay in your primary client and let your host agent dispatch peers on demand.    |
| **API proxies & model routers**                | `claude-code-router`, `9router`, CLIProxyAPI | Swap raw model APIs behind one client shell, losing native tool loops and client-only capabilities. AxisCrossWeave invokes official native headless CLIs locally, preserving full **`Model × Harness`** co-training. |
| **Manual Git worktrees & copy-paste handoffs** | Shell scripts, manual terminal tabs          | Humans manually copy prompts, watch runs, and relay diffs. AxisCrossWeave automates non-blocking background runs (`send`/`wait`), bounded `<= 8 KiB` snapshots (`observe`), and multi-stage `acw-flow` pipelines.    |

_For a deeper trade-off breakdown, see [Appendix: Comparison with Related Approaches](https://lastwhisper.dev/en/zen-of-harness-engineering/cospan-intro/#appendix-comparison-with-related-approaches)._

## FAQ

### Can I call OpenAI Codex from Claude Code (and vice versa)?

Yes. AxisCrossWeave supports bidirectional, peer-to-peer delegation across **Antigravity (`agy`)**, **OpenAI Codex (`codex`)**, **Claude Code (`claude`)**, **DeepSeek Harness (`dsh`)**, **Grok Build (`grok`)**, and **Cursor Agent CLI (`cursor`)** via native host slash commands (`/acw:codex` in Claude Code, `$acw:claude` or `$acw:agy` in Codex, `/acw-*` in Antigravity and DSH) and its stdio MCP server.

### How do I orchestrate Claude Code, Codex, and Antigravity together in one workflow?

Use `/acw-<harness>` for ad-hoc background dispatches, or save recurring multi-step pipelines in `.acw/flows/<name>/flow.mjs` with `acw/flow` (`agent`, `synthesize`, `orchestrate`, `refine`) and trigger them from any host via `/acw-flow`.

### Does AxisCrossWeave require a new IDE, API keys, or reverse proxies?

No. AxisCrossWeave runs locally as a pure ESM Node.js CLI, native plugin, and MCP server on top of the official CLIs you already authenticate (`agy`, `codex`, `claude`, `dsh`, `grok`, `cursor-agent`), reusing your existing subscriptions without proxying credentials.

### How does AxisCrossWeave avoid bloating my main context window?

Detached background workers write raw event streams out-of-tree under `~/.acw/trajectories/`. Your host agent stays unblocked, pulls bounded `<= 8 KiB` `observe` snapshots only when needed, and receives concise final deliverables—or compact L0 git change manifests during `refine()` loops.

## Roadmap

- [ ] **Cross-machine peer delegation over SSH** — Fire-and-collect async task handoff across machines (LAN / Tailscale) via short-lived SSH, keeping remote credentials and execution isolated without long-lived connections.

## References and License

- **Deep Dive** — [acw: Unified Orchestration Across Coding Agents](https://lastwhisper.dev/en/zen-of-harness-engineering/cospan-intro/) ([中文版](https://lastwhisper.dev/zen-of-harness-engineering/cospan-intro/)) · Design rationale behind `Model × Harness`, async progressive disclosure, real-world multi-harness workflows, and reflections toward `acw-flow`.
- **[`agy-staff`](https://github.com/keli-wen/agy-staff)** — Hire Google's Antigravity CLI (`agy`) as a fast worker and second brain across Claude Code, Codex, DeepSeek Harness, Pi, and OpenCode. AxisCrossWeave generalizes the async `jobs` protocol and progressive disclosure architecture first pioneered and benchmarked in `agy-staff` ([Bench v1 Tech Report](https://lastwhisper.dev/en/zen-of-harness-engineering/agy-staff-bench-v1/)).
- **Community** — [LINUX DO](https://linux.do/) (_Where possible begins_, a developer & AI community).
- **License** — [MIT](LICENSE) © 2026 Keli Wen · Release notes in [`docs/releases/`](docs/releases/) · Architecture & contributor guide in [`AGENTS.md`](AGENTS.md).
