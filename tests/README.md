# Verification & Test Guide (`tests/README.md`)

Single source of truth for Cospan's offline test suite, shared fixtures, verification tiers, and known blind spots. For setup, change-surface checks, and releases, see [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## 1. Running Tests

[`tests/run.mjs`](run.mjs) discovers every `*.test.mjs` recursively across Node `>= 20.6` with zero runtime dependencies and zero token burn:

```bash
npm test                                    # full offline suite
npm test -- flow                            # programmable workflow suite
npm test -- hosts                           # one domain directory
npm test -- hosts/sidebar-ui.test.mjs       # one test file
node tests/run.mjs --test-timeout=60000     # pass node --test flags directly
```

## 2. Domain Layout & Placement

Keep `tests/` root limited to `run.mjs` and this README. Append new regression cases to the matching domain file instead of creating per-PR or per-round files:

| Directory          | Owns                                                                                                                                     |
| :----------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/harnesses/` | Target harness adapters (`src/runtime/harnesses/*`), flag mapping, error propagation, model/effort resolution                            |
| `tests/flow/`      | Programmable `.mjs` workflows (`cospan/flow` primitives `agent`/`synthesize`/`orchestrate`/`refine`, loader, git-delta, trace, MCP/CLI)  |
| `tests/hosts/`     | Host bundles & sidebars (`dsh/index.mjs`, `dsh/client.js`, Antigravity sidecar, `cospan-board.js` polling, installer, MCP, version sync) |
| `tests/runtime/`   | CLI commands, detached workers, job store, `wait` / `observe` / `cancel`, `repo-family`, `state-lock`                                    |
| `tests/windows/`   | Windows `.cmd` shim unwrapping, `windowsHide: true` invariants, Windows process/runtime behavior                                         |

## 3. Shared Helpers & Deterministic Fakes

Reuse existing helpers and fakes before writing new harnesses:

- [`tests/helpers/paths.mjs`](helpers/paths.mjs): canonical `ROOT_DIR`, `SRC_DIR`, `TESTS_DIR`, `COSPAN_BIN`, `MCP_SERVER`, and `FAKE_FILES` (`agy`, `codex`, `claude`, `dsh`, `grok`).
- [`tests/helpers/flow.mjs`](helpers/flow.mjs): `BIN`, `FAKE_FLOW_CLI`, `makeTempGitRepo`, and isolated `runFlowCospan` runner for `cospan-flow` tests.
- [`tests/helpers/sidebar.mjs`](helpers/sidebar.mjs): `withTempWorkspaces`, `withTempWorkspace`, `runCospanInHome`, and `loadDshClientModule` (`window.__ModuleLoader__` + minimal React stub).
- [`tests/helpers/windows.mjs`](helpers/windows.mjs): `WIN_ONLY`, `rmTree`, `buildChildEnv`, `makeTempGitRepo`, `createCmdShimFixture`, `runCospan`, and `spawnTracked`.
- [`tests/fakes/`](fakes/): deterministic fake target CLIs (`fake-{agy,codex,claude,dsh,grok}.mjs` and `fake-flow-cli.mjs`) mirroring real upstream flag/NDJSON contracts.

## 4. Verification Tiers, Cost & Blind Spots

For sidebar UI PRs, start the live smoke check with `npm run preview:ui -- --fixtures`. Open the printed loopback URL, switch between single and multiple roots, and inspect job cards and the Flow timeline at 300px and 340px in both themes and at 13px and 16px host fonts. Refresh after editing shared assets. Use `--port 8080` to choose the wrapper port. Omitting `--fixtures` loads your local trajectories and enables real job actions. Keep the URL private and stop the preview with Ctrl+C.

The preview simulates `--vscode-font-size`. Antigravity 2.40.0 omits font size from the sidecar’s `theme-change` payload even at 16px, so expect Auto to stay at 100% and use the manual control to test 125%. In DSH, change the content font from 14px to 16px and check that Auto follows `--dsh-content-font-size` on `body` from 108% to 125% without remounting.

| Check                                       | Cost / Isolation                       | Proves                                                                                                                                        | Known Blind Spots                                                                                 |
| :------------------------------------------ | :------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| `npm run lint` & `npm run format:check`     | ~2s, static                            | ESM imports, Prettier, modularity caps (`<= 600` lines, `<= 120` lines/fn, `<= 20` complexity, zero cycles)                                   | No runtime behavior                                                                               |
| `npm test`                                  | Seconds, 100% offline, 0 tokens        | CLI/MCP contracts, workers, locks, harnesses, host sidebars against deterministic fakes                                                       | Real upstream CLI flags, real Electron/DSH/browser rendering, Windows-only handle locking on Unix |
| `node bin/cospan.mjs doctor --check`        | Seconds, 0 tokens, local CLIs          | Real installed CLI `--help` flag contracts (`src/runtime/targets/contract-check.mjs`)                                                         | Skips CLIs not installed locally; no live model inference                                         |
| `npm run sync:bundles`                      | Seconds, deterministic local codegen   | Regenerates checked-in `src/mcp/targets-metadata.mjs`, `dsh/client.js`, `skills/*`, `.codex-plugin/plugin.json`, and `.mcp.json` from sources | Live host loading and registration                                                                |
| `Tests (Windows)` CI (`windows-latest`)     | Automatic on non-draft PRs & `master`  | `.cmd` shims, `windowsHide`, file-handle release, Windows lock retries                                                                        | Skipped while PR is Draft; first-time external PRs require one-click maintainer CI approval       |
| Live smoke (`doctor --ping` / live host UI) | Opt-in, burns tokens / needs live host | End-to-end upstream CLI or host UI behavior                                                                                                   | Never run in `npm test`; report observed output separately in the PR body                         |

## 5. Repo-Specific Test Rules

1. **Zero token burn & strict isolation:** Always point `COSPAN_HOME` and `COSPAN_CONFIG_DIR` to a temp directory and override `AGY_BIN`, `CODEX_BIN`, `CLAUDE_BIN`, `DSH_BIN`, and `GROK_BIN` with `FAKE_FILES` so tests never touch `~/.cospan/` or call real CLIs.
2. **Temp-directory teardown.** Wait for or cancel background jobs, then call `rmTree(dir)` from [the Windows test helpers](helpers/windows.mjs). It retries transient locks with bounded backoff. On Windows a worker or antivirus scanner can keep a temp directory locked after the job finishes. If retries run out, teardown tolerates `EBUSY`, `EPERM`, or `ENOTEMPTY` only for entries beneath `os.tmpdir()`. Other failures surface normally.
3. **Mirror real upstream CLI flags:** Inspect the real binary's `--help` output first, update the target's `contracts` in [`src/runtime/targets/catalog.mjs`](../src/runtime/targets/catalog.mjs) (checked by [`src/runtime/targets/contract-check.mjs`](../src/runtime/targets/contract-check.mjs)), and reflect real flag asymmetries (e.g., `codex exec resume` rejecting `-C`/`-s`) in `tests/fakes/`.
