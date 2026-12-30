# Pi Coding Agent (`pi`)

Delegate repository review, debugging, and implementation to Pi headless sessions.

- **Support**: Maintainer-supported on a best-effort basis. Report regressions via GitHub issues with the CLI version, OS, host, resolved binary source (`cospan doctor --check`), and a minimal redacted reproduction.
- **Setup & binary**: binary `pi`, override `PI_BIN`. Install [Pi](https://pi.dev/) with its official installer or through npm (`@earendil-works/pi-coding-agent`). Use Pi 1.12.0 or later with the `agent_settled` JSON stream event and Node.js 22.19.0 or later. Verified with Pi 1.12.0. The managed launcher is under `$PI_CODING_AGENT_DIR/bin` or `~/.pi/agent/bin`.
- **Models**: defaults to native CLI settings (`inherit`); pass an explicit `model` / `--model` verbatim when overriding.
- **Reasoning effort**: pass separately via `effort` / `--effort`: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`.
- **Permissions & sandbox**: `ask` and `--readonly` expose only `read,grep,find,ls`, disable extensions and MCP, and pass `--offline` to disable startup network operations. Writable `send` uses native Pi settings. Pi has no OS sandbox, so `--restricted` fails explicitly.
- **Session resume**: Supported via `continue` (native `--session`).
- **Native settings**: Use `pi --list-models [search]` to look up a model ID when needed. Cospan forwards the effort to `--thinking` and uses the existing Pi provider login.
