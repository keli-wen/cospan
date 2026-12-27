# Kiro CLI (`kiro`)

Delegate repository research, code review, debugging, or scoped implementation tasks to local Kiro CLI (`kiro-cli`) headless sessions.

Use the dispatch, wait, and result workflow in `SKILL.md` with target ID `kiro`.

- **Support**: Maintainer-supported on a best-effort basis. Report regressions via GitHub issues with the CLI version, OS, host, resolved binary source (`cospan doctor --check`), and a minimal redacted reproduction.
- **Setup & binary**: binary `kiro-cli`, override `KIRO_BIN`. Install Kiro CLI from https://kiro.dev/docs/getting-started/installation/, verify with `kiro-cli --version`, and authenticate natively via `kiro-cli login` or `KIRO_API_KEY`.
- **Models**: defaults to native CLI settings (`inherit`); pass an explicit `model` / `--model` verbatim when overriding.
- **Reasoning effort**: pass separately via `effort` / `--effort`: `low`, `medium`, `high`, `xhigh`, `max`.
- **Permissions & sandbox**: `ask` and `--readonly` pass `--workspace-trust=untrusted` and `--trust-tools=read_file,grep_search` (not a read-only filesystem guarantee; only `--readonly` `send` checks post-run git deltas). `--restricted` passes `--sandbox` (Kiro V3 command sandbox; fails closed on startup if unavailable) without `--trust-all-tools`. Writable `send` respects native Kiro permissions without `--trust-all-tools`; grant tool permissions in Kiro for autonomous edits.
- **Session resume**: Supported via `continue` (native `--resume-id`).
- **On-demand model discovery**: Inherit without lookup by default, and pass explicit full IDs verbatim. Only on request or for an ambiguous model name, run `kiro-cli chat --list-models --format json` using the same resolved binary shown by `cospan doctor --check`—never guess model IDs.
- **Native auth only**: Uses existing local `kiro-cli` login or `KIRO_API_KEY`; never copy credentials or run interactive login during delegated turns.
