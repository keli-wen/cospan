# Installing & Upgrading Cospan — A Guide for Coding Agents

You are a coding agent asked to install, upgrade, or verify **Cospan**. Follow this guide top to bottom. When you finish (or get blocked), report the outcome to the user **in the user's own language** — the language they have been using with you, not necessarily English.

> [!IMPORTANT]
> If you reached this file through a URL, read its **raw** text — `curl -fsSL https://raw.githubusercontent.com/keli-wen/cospan/master/docs/INSTALL_FOR_AGENTS.md` — or clone the repo. Fetching a rendered HTML page through a web-summarizing tool can paraphrase commands and break installation.

## 0. Prerequisites

1. **Node.js `>= 20.6` and `git`** — verify `node --version` and `git --version`. Cospan uses pure ESM with zero runtime dependencies.
2. **Target harness CLIs (`agy`, `claude`, `codex`, `dsh`, `grok`)** — check which CLIs are installed and authenticated on this machine (`command -v agy claude codex dsh grok` on macOS/Linux, or `Get-Command agy, claude, codex, dsh, grok` in PowerShell). Cospan only needs the host you run in plus whichever peer harnesses the user wants to delegate to.
   - **Never install or authenticate missing target CLIs yourself.** If a target CLI the user wants is missing or unauthenticated, tell them how to install/sign in to that CLI and let them handle it.

## 1. Detect Which Host Harness You Are Running In

Follow the section matching the host harness you are currently running inside (or the host(s) the user asked you to set up):

- **Antigravity (`agy`)** — you use `/cospan-*` skills, `run_command`, and plugins under `~/.gemini/config/plugins/` → **Section 2a**
- **Claude Code (`claude`)** — you use `/cospan:*` skills, `CLAUDE.md`, and `claude plugin` → **Section 2b**
- **OpenAI Codex (`codex`)** — you use `$cospan:*` skills, `AGENTS.md`, and `codex plugin` → **Section 2c**
- **DeepSeek Harness (`dsh`)** — you run inside DeepSeek Harness (Desktop or Web), have `plugin_manager` or `dsh plugin`, and invoke `/cospan-*` skills → **Section 2d**
- **Grok Build (`grok`)** — you run inside xAI Grok Build CLI and manage plugins via `grok plugin` → **Section 2e**

### npm CLI & optional host install (`v0.2.4+`)

- **Standalone CLI:** `npm install -g cospan@latest` (verify with `cospan doctor --check`), or `npx cospan@latest doctor` for a one-off check (temporary `npx` cache cannot back persistent host plugins).
- **Optional host integration (new npm-managed installs only):** after global install, run **only** the requested host — `cospan install --host agy` (Antigravity) or `cospan install --host codex` (Codex, registers `cospan@cospan-local`). On upgrade, repeat the global install and the same host command, restart the host, and verify via Section 3. Keep existing marketplace installs on their original channel.

## 2a. Antigravity (`agy`) — Install / Upgrade

**Install** (or point `COSPAN_REPO` to a user-provided local checkout path):

- macOS / Linux (bash/zsh):

  ```bash
  git clone https://github.com/keli-wen/cospan.git ~/.cospan/repo
  node ~/.cospan/repo/bin/cospan.mjs install --host agy
  ```

- Windows (PowerShell):

  ```powershell
  git clone https://github.com/keli-wen/cospan.git "$HOME\.cospan\repo"
  node "$HOME\.cospan\repo\bin\cospan.mjs" install --host agy
  ```

`install --host agy` detects installed peer CLIs (`agy`, `codex`, `claude`, `dsh`, `grok`), writes `~/.gemini/config/plugins/cospan/` (skills `cospan-<target>` + `cospan-flow` + `cospan-jobs` + sidecar `cospan_board`), and initializes `~/.cospan/config.json` and `~/.cospan/targets.json`. Pass `--force` if the user wants skills mounted even for targets not yet installed.

**Upgrade** an existing `~/.cospan/repo` install:

```bash
git -C ~/.cospan/repo pull --ff-only
node ~/.cospan/repo/bin/cospan.mjs install --host agy
```

_(On Windows PowerShell, replace `~/.cospan/repo` with `"$HOME\.cospan\repo"`.)_

Tell the user to **reload/restart Antigravity** if skills or the `Cospan` sidebar panel do not appear immediately.

## 2b. Claude Code (`claude`) — Install / Upgrade

Use the `claude` CLI (humans can type `/plugin ...` in the TUI; from shell tools, run `claude plugin ...`):

**Install** (use a local path instead of `keli-wen/cospan` if the user supplied a local checkout):

```bash
claude plugin marketplace add keli-wen/cospan
claude plugin install cospan@cospan
```

**Upgrade** an existing install:

```bash
claude plugin marketplace update cospan
claude plugin update cospan@cospan
```

> [!IMPORTANT]
> `claude plugin install` does not upgrade an already-installed plugin, and `claude plugin update` skips updating if `version` in `.claude-plugin/plugin.json` has not bumped. If the marketplace git commit moved without a version bump (check `gitCommitSha` in `~/.claude/plugins/installed_plugins.json` against `git -C ~/.claude/plugins/marketplaces/cospan log -1`), refresh explicitly:
>
> ```bash
> claude plugin uninstall cospan@cospan && claude plugin install cospan@cospan
> ```

Verify with `claude plugin list` that `cospan@cospan` is enabled. **A Claude Code restart is required** before `/cospan:*` skills and the `cospan` MCP server load into the active session.

## 2c. OpenAI Codex (`codex`) — Install / Upgrade

**Install** (or pass a local checkout path if the user supplied one):

```bash
codex plugin marketplace add https://github.com/keli-wen/cospan
codex plugin add cospan@cospan
```

**Upgrade** an existing install:

```bash
codex plugin marketplace upgrade
codex plugin add cospan@cospan
```

**Restart Codex** afterwards — Codex caches plugins per version directory.

> [!NOTE]
> Once loaded, always prefer the bundled **`cospan_*` MCP tools** (`cospan_send`, `cospan_wait`, `cospan_continue`, `cospan_observe`, `cospan_ask`, `cospan_cancel`, `cospan_flow`) over raw shell fallback calls, because the MCP server runs outside Codex's command sandbox where peer CLIs need network/keychain/local socket access.

## 2d. DeepSeek Harness (`dsh`) — Install / Upgrade

Requires `pnpm` on `PATH` when installing via CLI.

- If you have the native `plugin_manager` tool in your session:

  ```json
  {
    "action": "install_bundle",
    "target": "github:keli-wen/cospan",
    "enabled": true
  }
  ```

- Or from the terminal (`--profile desktop` for the Desktop app, `--profile web` for Web):

  ```bash
  dsh plugin --profile desktop add github:keli-wen/cospan
  ```

  _(For a local checkout during development, pass `/absolute/path/to/cospan` instead of `github:keli-wen/cospan`.)_

**Upgrade** to a newer tag or commit ref:

```bash
dsh plugin --profile desktop add 'github:keli-wen/cospan#<tag-or-commit>'
```

Once enabled, the Cordis bundle (`dsh/index.mjs` + `dsh/client.js`) registers `/cospan-*` skills (including `/cospan-flow`), native `cospan_*` tools (including `cospan_flow`), `/cospan-ctl`, and the right-sidebar task panel.

## 2e. Grok Build (`grok`) — Install / Upgrade

**Install** (from GitHub marketplace, or directly from a local checkout via `grok plugin install /path/to/cospan --trust`):

```bash
grok plugin marketplace add keli-wen/cospan
grok plugin install cospan@cospan --trust
```

**Upgrade** an existing install:

```bash
grok plugin update cospan
```

Restart Grok Build afterwards so the bundled `skills/` and `cospan` MCP server load cleanly into the active session.

## 3. Verification & Optional Smoke Test

1. **Zero-token CLI & contract verification (run this automatically):**
   For a global npm installation, run `cospan doctor --check`. Otherwise, find the active installation's `<cospan-root>` for your host.
   - **`agy`** uses the checkout you installed from (typically `~/.cospan/repo`).
   - **`claude`** records `installPath` in `~/.claude/plugins/installed_plugins.json`.
   - **`codex`** shows the plugin path in `codex plugin list`.
   - **`dsh`** installs the bundle under the [active profile](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/reference/README.md). Check `dsh plugin --profile desktop list` (or `--profile web`) and follow `<profile>/node_modules/cospan` to the package root. Profiles default to `~/.dsh/profiles/<name>` unless `DSH_HOME` is set.
   - **`grok`** lists installed plugins with [`grok plugin list --json`](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/09-plugins.md). Locate the enabled Cospan plugin directory containing `.grok-plugin/plugin.json` (`GROK_PLUGIN_ROOT` inside its hooks).

   Confirm that the directory contains `bin/cospan.mjs`, then run the check from the target workspace.

   ```bash
   node "<cospan-root>/bin/cospan.mjs" doctor --check
   ```

   This probes installed peer binaries and verifies `--help` CLI flag contracts without spending any model tokens.
   - Cospan uses the first available CLI in this order: an explicit environment override (`AGY_BIN`, `CODEX_BIN`, `CLAUDE_BIN`, `DSH_BIN`, or `GROK_BIN`), an executable explicitly pinned in `~/.cospan/targets.json`, the first match on `PATH`, standard install locations (including supported desktop bundles last), then a path remembered by `cospan install` for hosts with a limited `PATH`. An explicit environment override always wins, even if invalid.
   - To pin a CLI, set `binary` to its full path and `"pinned": true` on its entry under `targets`. Install preserves explicit pins and never creates one automatically.
   - Check the path and source shown by `cospan doctor --check` in the affected host. Keep that CLI up to date and verify that its signed-in account and subscription allow the requested model. Cospan does not compare versions across installations or upgrade CLIs.

2. **Optional live smoke test (ask the user before spending model quota):**
   After restarting the host harness (or invoking `cospan` directly), ask the user if they want to run a quick zero-tool check on a target of their choice:
   - Via skill/MCP: e.g. `/cospan-codex` / `/cospan:codex` / `$cospan:codex` asking `"reply with OK"` (calls `cospan_ask`), or
   - Via CLI: `node "<cospan-root>/bin/cospan.mjs" doctor --ping` (pings every installed target).

## 4. Config & Execution Model Notes

- **Permissions**: Tool-using `send` runs `unrestricted` by default so builds, tests, and local sockets do not stall. Pass `--readonly` (or `readonly: true`) for inspection/review, and `--restricted` (or `"permissions": "restricted"` in `config.json`) when OS sandboxing is wanted.
- **Layered config**: Effective settings merge built-ins → `~/.cospan/config.json` → `~/.cospan/trajectories/<repo-hash>/config.json` → `<workspace>/.cospan/config.json`. Run `cospan config` to inspect active defaults and override provenance, or `cospan config --init --global` to create a starter override file.
- **Out-of-tree state**: Job logs, diffs, and trajectories live under `~/.cospan/trajectories/` so the target repository's `git status` stays clean.
- **Job history** keeps the newest 200 finished jobs per trajectory by default. Set `maxRetainedJobs` in `~/.cospan/config.json` or in `~/.cospan/trajectories/<repo-hash>/config.json` for a per-trajectory override. Use `0` to keep unlimited history or any positive safe integer to keep that many finished jobs. Negative numbers and other invalid values are silently ignored, so the next lower-priority setting or the default applies. Delete individual jobs from the sidebar to clear selected history. If you switch back to a positive limit, the next job-state write removes the oldest excess finished jobs and their Cospan artifacts. Running jobs are exempt from the limit.
- **Programmable workflows (`cospan-flow`)**: Store multi-step `.mjs` workflows in `<workspace>/.cospan/flows/<name>/flow.mjs` (or `<name>.mjs`) or `~/.cospan/flows/`; invoke via `/cospan-flow` / `/cospan:flow` / `$cospan:flow` (`cospan_flow` MCP or `cospan flow` CLI) and inspect stage profiles with `cospan flow trace`.

### Windows & Proxy Notes

- **Windows shims.** Cospan automatically unwraps simple `.cmd` shims and runs their targets with `node.exe`, including extensionless scripts with a plain Node shebang. Wrappers that change the environment or working directory keep their shell behavior.
- **Stale jobs.** Cospan checks process creation times to detect PID reuse. If a different process owns the PID, the stale job reports `worker_pid_reused` and cancellation leaves the new process alone.
- **Windows DSH sandbox.** With `--restricted`, the DSH ACL sandbox can fail with `0xC0000142` when a child process has no inherited console. Check for a newer DSH build. For trusted tasks, retry with the default `--unrestricted` mode.
- **Proxies.** When a proxy is configured, Cospan adds missing loopback entries (`localhost`, `127.0.0.1`, `::1`) to `NO_PROXY` for child CLIs. Set `COSPAN_LOOPBACK_NO_PROXY=0` to opt out.

### Target environment on Linux SSH and Codex MCP

If `agy` works in an SSH shell but fails through Codex MCP, the host may have dropped the SSH or proxy variables. On headless Linux, this can make `agy` try an unavailable system keyring or report an unrecognized model when it cannot fetch the model list. Leave `~/.cospan/config.json` sparse (`{}`) by default; when needed, merge **`defaultEnv`** into **`~/.cospan/config.json`** to fill missing variables without overriding a shell or host that already sets them:

```json
{
  "defaultEnv": {
    "shared": {
      "HTTPS_PROXY": "http://127.0.0.1:7890"
    },
    "targets": {
      "agy": {
        "AGY_CLI_FORCE_FILE_TOKEN_STORAGE": "1"
      }
    }
  }
}
```

Replace the proxy URL with your own or omit `shared` if unnecessary. File token storage is appropriate only if you want `agy` to store credentials on disk.

If you explicitly want to **override or remove** inherited host variables (instead of fallback-only defaults), use the optional **`env`** block (`string` overrides that key; `null` unsets it; all other inherited keys stay intact):

```json
{
  "env": {
    "shared": {
      "HTTPS_PROXY": "http://127.0.0.1:7890"
    },
    "targets": {
      "agy": {
        "AGY_CLI_FORCE_FILE_TOKEN_STORAGE": "1",
        "UNWANTED_VAR": null
      }
    }
  }
}
```

- Within either `defaultEnv` or `env`, `targets.<target>` wins over `shared`. For `defaultEnv`, an inherited empty string counts as set; on POSIX, either uppercase or lowercase spelling blocks defaults for `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY`; Windows matches all keys case-insensitively.
- Values are literal strings, including `${VAR}`. Only `env` accepts `null`. Keys must be nonempty and cannot contain `=` or begin with `COSPAN_` in any case. NUL bytes are invalid in keys and values.
- Flow metadata and then explicit step `env` take precedence. Cospan adds loopback exemptions to `NO_PROXY` last when a proxy is active. Set `COSPAN_LOOPBACK_NO_PROXY=0` in the host environment to disable this.
- Cospan reads these blocks afresh for `ask`, `send`, `continue`, `restart`, flow targets and `doctor --ping`. Leave cached plugin `.mcp.json` files alone. Discovery and `--help` probes receive the host environment. Keep the global file private and avoid printing secrets from targets. Cospan does not copy these blocks into job specs or state.
- Run `cospan config` to check key names, redacted values and sources, then `cospan doctor --check --offline` to check proxy hints without invoking a model. Both warn about ignored environment blocks in legacy global, trajectory, workspace and explicit (`--config` or `COSPAN_CONFIG`) files.

## 5. Report Back

Summarize cleanly in the user's language:

1. Whether install/upgrade succeeded (and from GitHub or a local checkout).
2. The `doctor --check` inventory (which of `agy`, `codex`, `claude`, `dsh`, `grok` are `READY` vs `NOT FOUND`).
3. Whether the user needs to **restart/reload** their host client before using `/cospan-*` / `/cospan:*` / `$cospan:*`.
4. Offer the optional live smoke test if not already run.
