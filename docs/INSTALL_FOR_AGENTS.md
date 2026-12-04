# Installing & Upgrading AxisCrossWeave — A Guide for Coding Agents

You are a coding agent asked to install, upgrade, or verify **AxisCrossWeave**. Follow this guide top to bottom. When you finish (or get blocked), report the outcome to the user **in the user's own language** — the language they have been using with you, not necessarily English.

> [!IMPORTANT]
> If you reached this file through a URL, read its **raw** text — `curl -fsSL https://raw.githubusercontent.com/maplebluewei/cospan/master/docs/INSTALL_FOR_AGENTS.md` — or clone the repo. Fetching a rendered HTML page through a web-summarizing tool can paraphrase commands and break installation.

## 0. Prerequisites

1. **Node.js `>= 20.6` and `git`** — verify `node --version` and `git --version`. AxisCrossWeave uses pure ESM with zero runtime dependencies.
2. **Target harness CLIs (`agy`, `claude`, `codex`, `dsh`, `grok`, `cursor-agent`)** — check which CLIs are installed and authenticated on this machine (`command -v agy claude codex dsh grok cursor-agent` on macOS/Linux, or `Get-Command agy, claude, codex, dsh, grok, cursor-agent` in PowerShell). AxisCrossWeave only needs the host you run in plus whichever peer harnesses the user wants to delegate to.
   - **Never install or authenticate missing target CLIs yourself.** If a target CLI the user wants is missing or unauthenticated, tell them how to install/sign in to that CLI and let them handle it.

## 1. Detect Which Host Harness You Are Running In

Follow the section matching the host harness you are currently running inside (or the host(s) the user asked you to set up):

- **Antigravity (`agy`)** — you use `/acw-*` skills, `run_command`, and plugins under `~/.gemini/config/plugins/` → **Section 2a**
- **Claude Code (`claude`)** — you use `/acw:*` skills, `CLAUDE.md`, and `claude plugin` → **Section 2b**
- **OpenAI Codex (`codex`)** — you use `$acw:*` skills, `AGENTS.md`, and `codex plugin` → **Section 2c**
- **DeepSeek Harness (`dsh`)** — you run inside DeepSeek Harness (Desktop or Web), have `plugin_manager` or `dsh plugin`, and invoke `/acw-*` skills → **Section 2d**
- **Grok Build (`grok`)** — you run inside xAI Grok Build CLI and manage plugins via `grok plugin` → **Section 2e**

## 2a. Antigravity (`agy`) — Install / Upgrade

**Install** (or point `ACW_REPO` to a user-provided local checkout path):

- macOS / Linux (bash/zsh):

  ```bash
  git clone https://github.com/maplebluewei/cospan.git ~/.acw/repo
  node ~/.acw/repo/bin/acw.mjs install --host agy
  ```

- Windows (PowerShell):

  ```powershell
  git clone https://github.com/maplebluewei/cospan.git "$HOME\.acw\repo"
  node "$HOME\.acw\repo\bin\acw.mjs" install --host agy
  ```

`install --host agy` detects installed peer CLIs (`agy`, `codex`, `claude`, `dsh`, `grok`, `cursor`), writes `~/.gemini/config/plugins/acw/` (skills `acw-<target>` + `acw-flow` + `acw-jobs` + sidecar `acw_board`), and initializes `~/.acw/config.json` and `~/.acw/targets.json`. Pass `--force` if the user wants skills mounted even for targets not yet installed.

**Upgrade** an existing `~/.acw/repo` install:

```bash
git -C ~/.acw/repo pull --ff-only
node ~/.acw/repo/bin/acw.mjs install --host agy
```

_(On Windows PowerShell, replace `~/.acw/repo` with `"$HOME\.acw\repo"`.)_

Tell the user to **reload/restart Antigravity** if skills or the `AxisCrossWeave` sidebar panel do not appear immediately.

## 2b. Claude Code (`claude`) — Install / Upgrade

Use the `claude` CLI (humans can type `/plugin ...` in the TUI; from shell tools, run `claude plugin ...`):

**Install** (use a local path instead of `maplebluewei/cospan` if the user supplied a local checkout):

```bash
claude plugin marketplace add maplebluewei/cospan
claude plugin install acw@acw
```

**Upgrade** an existing install:

```bash
claude plugin marketplace update acw
claude plugin update acw@acw
```

> [!IMPORTANT]
> `claude plugin install` does not upgrade an already-installed plugin, and `claude plugin update` skips updating if `version` in `.claude-plugin/plugin.json` has not bumped. If the marketplace git commit moved without a version bump (check `gitCommitSha` in `~/.claude/plugins/installed_plugins.json` against `git -C ~/.claude/plugins/marketplaces/acw log -1`), refresh explicitly:
>
> ```bash
> claude plugin uninstall acw@acw && claude plugin install acw@acw
> ```

Verify with `claude plugin list` that `acw@acw` is enabled. **A Claude Code restart is required** before `/acw:*` skills and the `acw` MCP server load into the active session.

## 2c. OpenAI Codex (`codex`) — Install / Upgrade

**Install** (or pass a local checkout path if the user supplied one):

```bash
codex plugin marketplace add https://github.com/maplebluewei/cospan
codex plugin add acw@acw
```

**Upgrade** an existing install:

```bash
codex plugin marketplace upgrade
codex plugin add acw@acw
```

**Restart Codex** afterwards — Codex caches plugins per version directory.

> [!NOTE]
> Once loaded, always prefer the bundled **`acw_*` MCP tools** (`acw_send`, `acw_wait`, `acw_continue`, `acw_observe`, `acw_ask`, `acw_cancel`, `acw_flow`) over raw shell fallback calls, because the MCP server runs outside Codex's command sandbox where peer CLIs need network/keychain/local socket access.

## 2d. DeepSeek Harness (`dsh`) — Install / Upgrade

Requires `pnpm` on `PATH` when installing via CLI.

- If you have the native `plugin_manager` tool in your session:

  ```json
  {
    "action": "install_bundle",
    "target": "github:maplebluewei/cospan",
    "enabled": true
  }
  ```

- Or from the terminal (`--profile desktop` for the Desktop app, `--profile web` for Web):

  ```bash
  dsh plugin --profile desktop add github:maplebluewei/cospan
  ```

  _(For a local checkout during development, pass `/absolute/path/to/acw` instead of `github:maplebluewei/cospan`.)_

**Upgrade** to a newer tag or commit ref:

```bash
dsh plugin --profile desktop add 'github:maplebluewei/cospan#<tag-or-commit>'
```

Once enabled, the Cordis bundle (`dsh/index.mjs` + `dsh/client.js`) registers `/acw-*` skills (including `/acw-flow`), native `acw_*` tools (including `acw_flow`), `/acw-ctl`, and the right-sidebar task panel.

## 2e. Grok Build (`grok`) — Install / Upgrade

**Install** (from GitHub marketplace, or directly from a local checkout via `grok plugin install /path/to/acw --trust`):

```bash
grok plugin marketplace add maplebluewei/cospan
grok plugin install acw@acw --trust
```

**Upgrade** an existing install:

```bash
grok plugin update acw
```

Restart Grok Build afterwards so the bundled `skills/` and `acw` MCP server load cleanly into the active session.

## 3. Verification & Optional Smoke Test

1. **Zero-token CLI & contract verification (run this automatically):**
   Locate the installed `acw` root (`~/.acw/repo` for `agy`; `installPath` from `~/.claude/plugins/installed_plugins.json` for `claude`; `codex plugin list` path for `codex`) and run:

   ```bash
   node "<acw-root>/bin/acw.mjs" doctor --check
   ```

   This probes installed peer binaries and verifies `--help` CLI flag contracts without spending any model tokens.
   - If a peer CLI shows `NOT FOUND` even though it is installed in a non-standard path, tell the user they can set `AGY_BIN` / `CODEX_BIN` / `CLAUDE_BIN` / `DSH_BIN` / `GROK_BIN` or pin binaries via `acw install`.

2. **Optional live smoke test (ask the user before spending model quota):**
   After restarting the host harness (or invoking `acw` directly), ask the user if they want to run a quick zero-tool check on a target of their choice:
   - Via skill/MCP: e.g. `/acw-codex` / `/acw:codex` / `$acw:codex` asking `"reply with OK"` (calls `acw_ask`), or
   - Via CLI: `node "<acw-root>/bin/acw.mjs" doctor --ping` (pings every installed target).

## 4. Config & Execution Model Notes

- **Permissions**: Tool-using `send` runs `unrestricted` by default so builds, tests, and local sockets do not stall. Pass `--readonly` (or `readonly: true`) for inspection/review, and `--restricted` (or `"permissions": "restricted"` in `config.json`) when OS sandboxing is wanted.
- **Layered config**: Effective settings merge built-ins → `~/.acw/config.json` → `~/.acw/trajectories/<repo-hash>/config.json` → `<workspace>/.acw/config.json`. Run `acw config` to inspect active defaults and override provenance, or `acw config --init --global` to create a starter override file.
- **Out-of-tree state**: Job logs, diffs, and trajectories live under `~/.acw/trajectories/` so the target repository's `git status` stays clean.
- **Programmable workflows (`acw-flow`)**: Store multi-step `.mjs` workflows in `<workspace>/.acw/flows/<name>/flow.mjs` (or `<name>.mjs`) or `~/.acw/flows/`; invoke via `/acw-flow` / `/acw:flow` / `$acw:flow` (`acw_flow` MCP or `acw flow` CLI) and inspect stage profiles with `acw flow trace`.

## 5. Report Back

Summarize cleanly in the user's language:

1. Whether install/upgrade succeeded (and from GitHub or a local checkout).
2. The `doctor --check` inventory (which of `agy`, `codex`, `claude`, `dsh`, `grok`, `cursor` are `READY` vs `NOT FOUND`).
3. Whether the user needs to **restart/reload** their host client before using `/acw-*` / `/acw:*` / `$acw:*`.
4. Offer the optional live smoke test if not already run.
