# Configuration & Target Troubleshooting

On-demand reference for [INSTALL_FOR_AGENTS.md](INSTALL_FOR_AGENTS.md). Read only the section matching the user's issue.

## Inspect Effective Configuration

Run `cospan config` (effective defaults, override provenance, redacted env keys, and warnings) and `cospan doctor --check --offline` (binary resolution, CLI flag contracts, and proxy hints without network update checks) from the affected workspace and host. Never overwrite or reset a user's config without explicit consent.

For scripts, check whether the target ID appears in `doctor --json` under `targets` or in `install --json` under `discovered` to determine whether Cospan supports it. The entry's `installed` flag tells you whether Cospan found a local executable. Use `doctor --check --json` to check CLI flag compatibility separately.

## Wrong CLI or Unavailable Model

Cospan resolves each target CLI in this exact order:

1. Explicit env override (`AGY_BIN`, `CODEX_BIN`, `CLAUDE_BIN`, `DSH_BIN`, `GROK_BIN`, `KIRO_BIN`) — always wins, even if invalid.
2. Explicit pin in `~/.cospan/targets.json` (`"pinned": true` with an executable `binary` path).
3. First executable match on `PATH`.
4. Standard / desktop fallback locations.
5. Path remembered by `cospan install` for GUI hosts with a limited `PATH`.

To pin a CLI explicitly, edit `~/.cospan/targets.json` (`cospan install` preserves explicit pins and never creates one automatically):

```json
{
  "targets": {
    "codex": { "binary": "/opt/homebrew/bin/codex", "pinned": true }
  }
}
```

Cospan does not compare versions across installations or upgrade CLIs. If a model is unavailable, update the selected binary shown by `cospan doctor --check` and confirm the signed-in account has access.

## Target Environment on SSH, MCP & Proxies

MCP hosts (such as Codex CLI) and desktop apps can strip shell variables (`SSH_*`, `HTTPS_PROXY`), causing headless Linux `agy` keyring timeouts or model-list timeouts. Keep `~/.cospan/config.json` sparse (`{}`) by default; when needed, configure target env **only in user-global `~/.cospan/config.json`** (never edit cached `.mcp.json` files):

- **`defaultEnv` (recommended fallback)**: fills missing variables without overriding a shell or host that already sets them.

```json
{
  "defaultEnv": {
    "shared": { "HTTPS_PROXY": "http://127.0.0.1:7890" },
    "targets": { "agy": { "AGY_CLI_FORCE_FILE_TOKEN_STORAGE": "1" } }
  }
}
```

- **`env` (optional per-key override / unset)**: overrides listed keys (`string`) or removes them (`null`) while preserving all other inherited variables.

```json
{
  "env": {
    "shared": { "HTTPS_PROXY": "http://127.0.0.1:7890" },
    "targets": { "agy": { "UNWANTED_VAR": null } }
  }
}
```

Rules & safety boundaries:

- **Precedence (low → high)**: `defaultEnv.shared` → `defaultEnv.targets.<target>` → host `process.env` → `env.shared` → `env.targets.<target>` → flow metadata & explicit step `env` → loopback `NO_PROXY` hygiene.
- **Trust & validation**: accepted strictly in user-global `~/.cospan/config.json`; ignored with warnings in legacy global, trajectory, workspace, and `--config` / `COSPAN_CONFIG` files. Values are literal strings (no `${VAR}` interpolation; only `env` accepts `null`). Keys must be nonempty, contain no `=` or NUL bytes, and must not start with `COSPAN_` (any case).
- **Empty & cross-platform semantics**: an inherited empty string `""` counts as set for `defaultEnv`. On POSIX, either uppercase or lowercase spelling blocks `defaultEnv` for `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY`. Windows matches all keys case-insensitively.
- **Loopback `NO_PROXY`**: when any proxy variable is active, Cospan appends missing `localhost,127.0.0.1,::1` to `NO_PROXY` for child CLIs. Set `COSPAN_LOOPBACK_NO_PROXY=0` in the host environment to opt out.
- **Scope & secrets**: applied afresh at spawn time for `ask`, `send`, `continue`, `restart`, flow targets, and `doctor --ping` — never copied into job specs/state and never applied to CLI discovery or `--help` probes. Do not enable `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` automatically (stores tokens on disk), and never print credentials.

## Job History Retention

`maxRetainedJobs` keeps the newest `200` finished jobs per trajectory by default (`0` = unlimited). Set it in user-global `~/.cospan/config.json` (or legacy global / `~/.cospan/trajectories/<repo-hash>/config.json` for a per-trajectory override); workspace and explicit `--config` files cannot change it, and invalid values are ignored. Lowering a limit prunes excess finished jobs and their Cospan artifacts on the next state write. Running jobs are exempt.

## Windows-Specific Failures

- **DSH `--restricted` ACL sandbox (`0xC0000142`)**: can fail when a child process has no inherited console. Check for a newer DSH build first; do not silently switch the user's requested `--restricted` mode to `--unrestricted` without consent.

## WSL Workspaces on a Windows Host

A Windows host session opened by `dsh-wsl-workspace` reports a `\\wsl.localhost\<distro>\home\<user>\...` cwd while cospan inside WSL keeps its state in that distribution. Cospan resolves such a workspace against the distribution: the cospan home becomes `\\wsl.localhost\<distro>\home\<user>\.cospan`, and trajectory/repo-index directories are named from the Linux path (`/home/<user>/...`) so `cospan status`, `observe`, and the sidebar read exactly the jobs WSL-side cospan recorded instead of an empty Windows-home twin.

- The user home is inferred from the workspace path (`/home/<user>` or `/root`). A workspace elsewhere on the WSL filesystem keeps using the host's cospan home.
- An explicit `COSPAN_HOME` / `COSPAN_CONFIG_DIR` always wins over this resolution.
- Paths recorded into WSL state stay Linux paths; delegated target CLIs still run in the host process, so launch jobs from a shell inside the distribution when they must execute there.
