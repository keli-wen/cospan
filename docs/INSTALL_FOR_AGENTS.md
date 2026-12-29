# Install, Upgrade, or Verify Cospan — Guide for Coding Agents

Follow only the user's requested action (install, upgrade, or verify) and report back **in the user's language**.

> [!IMPORTANT]
> If you reached this file via URL, read its **raw** text — `curl -fsSL https://raw.githubusercontent.com/keli-wen/cospan/master/docs/INSTALL_FOR_AGENTS.md` (keep the same git ref if pinned to a tag) — or clone the repo. Summarized HTML pages can paraphrase commands and break installation.

## 0. Preflight

1. **Node.js `>= 20.6` and `git`**: verify `node --version` and `git --version`.
2. **Target CLIs (`agy`, `claude`, `codex`, `dsh`, `grok`, `kiro-cli`, `pi`)**: check presence with `command -v agy claude codex dsh grok kiro-cli pi` (macOS/Linux) or `Get-Command agy, claude, codex, dsh, grok, kiro-cli, pi` (PowerShell). Presence on `PATH` does **not** prove login/subscription, and desktop apps may install CLIs outside shell `PATH`.
3. **Never install or sign in to missing target CLIs yourself.** Tell the user which CLI is missing or unauthenticated and let them handle it.

## 1. Choose the Installation Channel

- Act on the host(s) the user requested, or the host you are currently running in if unspecified.
- When upgrading, detect and stay on the existing channel (do not mix `cospan@cospan` and `cospan@cospan-local`).
- For verification-only requests, skip directly to [Section 3](#3-verification--optional-smoke-test).

### Standalone CLI & npm-Managed Hosts

- **Standalone CLI**: `npm install -g cospan@latest` (verify with `cospan doctor --check`). Temporary `npx cospan@latest doctor` works for one-off checks only and cannot back persistent host plugins.
- **Optional npm-managed host integration (`agy` or `codex` only)**: after global install, always pass `--host` explicitly (`cospan install` defaults to `all`):
  - `cospan install --host agy`
  - `cospan install --host codex` (registers `cospan@cospan-local`; check output for `registration: WARN` or `skipped`).
- **Upgrade**: rerun `npm install -g cospan@latest` and the same `cospan install --host <host>`, restart the host, then verify via Section 3.

## 2. Native Host Install or Upgrade

### Antigravity (`agy`)

Use a user-provided local checkout path if supplied; otherwise default to `~/.cospan/repo` (`"$HOME\.cospan\repo"` on Windows PowerShell):

- **macOS / Linux**:
  - Install: `git clone https://github.com/keli-wen/cospan.git ~/.cospan/repo`
  - Upgrade: `git -C ~/.cospan/repo pull --ff-only`
  - Apply: `node ~/.cospan/repo/bin/cospan.mjs install --host agy` (pass `--force` to mount skills for targets not yet installed).
- **Windows (PowerShell)**:
  - Install: `git clone https://github.com/keli-wen/cospan.git "$HOME\.cospan\repo"`
  - Upgrade: `git -C "$HOME\.cospan\repo" pull --ff-only`
  - Apply: `node "$HOME\.cospan\repo\bin\cospan.mjs" install --host agy`
- Tell the user to **reload/restart Antigravity** if skills or the `Cospan` sidebar do not appear.

### Claude Code (`claude`)

Use `claude plugin ...` from shell tools (humans can type `/plugin ...` in the TUI; replace `keli-wen/cospan` with a local path if supplied):

- **Install**: `claude plugin marketplace add keli-wen/cospan` then `claude plugin install cospan@cospan`
- **Upgrade**: `claude plugin marketplace update cospan` then `claude plugin update cospan@cospan`
- **Cache caveat**: `install` does not upgrade an existing install, and `update` skips if `.claude-plugin/plugin.json` `version` has not bumped. If `gitCommitSha` in `~/.claude/plugins/installed_plugins.json` trails `git -C ~/.claude/plugins/marketplaces/cospan log -1`, refresh in two steps: run `claude plugin uninstall cospan@cospan`, then (if it succeeds) `claude plugin install cospan@cospan`.
- Verify `claude plugin list` shows `cospan@cospan` enabled, then **restart Claude Code**.

### OpenAI Codex (`codex`)

- **Install** (or pass a local checkout path): `codex plugin marketplace add https://github.com/keli-wen/cospan` then `codex plugin add cospan@cospan`
- **Upgrade**: `codex plugin marketplace upgrade` then `codex plugin add cospan@cospan`
- **Restart Codex** (plugins are cached per version). After restart, prefer bundled Cospan MCP tools over raw shell calls.

### DeepSeek Harness (`dsh`)

- CLI installs require `pnpm` on `PATH`.
- **Native `plugin_manager` tool**: `{"action":"install_bundle","target":"github:keli-wen/cospan","enabled":true}`
- **CLI** (`--profile desktop` or `--profile web`; pass a local checkout path for dev, or `github:keli-wen/cospan#<tag-or-commit>` to upgrade):
  `dsh plugin --profile desktop add github:keli-wen/cospan`

### Grok Build (`grok`)

- **Install**: `grok plugin marketplace add keli-wen/cospan` then `grok plugin install cospan@cospan --trust` (or `grok plugin install /path/to/cospan --trust` for a local checkout).
- **Upgrade**: `grok plugin update cospan`. **Restart Grok Build** afterwards.

### Oh My Pi (`omp`)

- **Install** (omp 19.4.9+): `omp plugin install cospan` or `omp plugin link "$PWD"` from a local checkout.
- **Upgrade**: `omp plugin upgrade cospan` or update the linked checkout. Start a new session to load the extension, bundled Skills and MCP server. Use `/subagents` to view Cospan jobs.

## 3. Verification & Optional Smoke Test

1. **Locate the active CLI** for the host being verified:

| Channel / Host | Where to find `<cospan-root>` or CLI                                                                                               |
| :------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| npm global     | Run `cospan doctor --check` directly                                                                                               |
| `agy` checkout | The checkout used for install (typically `~/.cospan/repo`)                                                                         |
| `claude`       | `installPath` in `~/.claude/plugins/installed_plugins.json`                                                                        |
| `codex`        | Path from `codex plugin list` (for `cospan@cospan-local`, read `cospanBin` in `mcp/cospan-runtime.json`)                           |
| `dsh`          | Active profile's `node_modules/cospan` (`dsh plugin --profile desktop\|web list`; default `~/.dsh/profiles/<name>`, or `DSH_HOME`) |
| `grok`         | Enabled plugin dir with `.grok-plugin/plugin.json` from `grok plugin list --json`                                                  |
| `omp`          | `~/.omp/plugins/node_modules/cospan` by default, or the linked checkout                                                            |

2. **Zero-token contract check (run automatically from the target workspace)**:

   ```bash
   node "<cospan-root>/bin/cospan.mjs" doctor --check
   ```

   Use `cospan doctor --check` for global npm installs; add `--offline` to skip update checks. Confirm the selected binary path, version, source, and `contract: OK / DRIFT / FAILED` for every target the user wants (`--check` skips missing targets and does not verify login/quota; an invalid `<TARGET>_BIN` override can mask a working CLI).

3. **Optional live smoke test (ask the user first before spending quota)**:
   With consent, test **one** requested target via `cospan_ask` or `cospan ask --to <target> --prompt "Reply OK"`. Never run `doctor --ping` automatically — it spends quota on every installed active target.

## 4. Only If Blocked

- Run `cospan config` and `cospan doctor --check --offline` with the same installed CLI to inspect paths, overrides, and warnings. Never reset user config, lower sandbox permissions, enable file token storage, or edit cached `.mcp.json` files automatically.
- For wrong CLI selection / pinning (`targets.json`), Linux SSH / Codex MCP / proxy environment (`defaultEnv` & `env`), job history retention (`maxRetainedJobs`), or Windows-specific failures, read only the relevant section of [CONFIG.md](CONFIG.md) (at the same git ref / raw URL).
- Tool-using `send` defaults to `unrestricted`; pass `--readonly` for read-only reviews.

## 5. Report Back

Summarize cleanly in the user's language:

1. Install/upgrade outcome and channel used (or exact blocker).
2. `doctor --check` results for requested targets (installed vs missing, `contract: OK / DRIFT / FAILED`, plus Codex `registration` status if npm-managed).
3. Whether the user must **restart/reload** their host client before using Cospan.
4. Offer a single-target live smoke test if not already run.
