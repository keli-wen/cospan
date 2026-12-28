# AGENTS.md

> `CLAUDE.md` is a symlink to this file so all coding-agent harnesses share one entry.

## Design for Agents

- Choose parameters, defaults, and skill instructions that minimize decisions and context for the calling agent.
- Treat proposed fixes as hypotheses. Verify the cause and look for ways to prevent the failure before adding recovery logic.
- Give agents the facts, constraints, and feedback they need to choose their next step.
- Test delegation end to end with real agents. Track task completion, extra tool calls, context use, and human intervention.

## Engineering & Modularity Invariants

1. **Pure ESM & Zero Runtime Dependencies**: Target Node `>=20.6` using `.mjs` modules only, `node:` prefixes for built-ins, and explicit `.mjs` extensions on relative imports. **Never add runtime `dependencies`**; tooling belongs strictly in `devDependencies` and must not enter `package.json` `"files"`.
2. **Thin Entrypoints (`src/cli.mjs`, `src/mcp/cospan-mcp.mjs`)**: Keep entry files strictly to argument/RPC dispatch and public re-exports—never accumulate state persistence, worker execution, diagnostics, or subcommand bodies inside a single file.
3. **Module Responsibilities**:
   - `src/cli/` owns argument parsing, help, update checks, and subcommands. `src/mcp/` owns the self-contained stdio MCP bundle copied into host installs.
   - `src/runtime/targets/` owns the authoritative target catalog (`catalog.mjs`), configuration, binary discovery, CLI contract checks (`contract-check.mjs`), and package paths. `src/runtime/observation.mjs` supplies shared activity tracking. `src/runtime/harnesses/` owns flat per-harness adapters, DSH profile filtering, and shared session/stream outcome helpers.
   - `src/runtime/jobs/` owns job contracts, state, workers, diagnostics, locking, and process trees. `src/runtime/flow/` owns workflow primitives, the loader, git deltas, and traces.
   - `src/hosts/install/` builds host bundles and skill templates. `src/hosts/sidebar/` serves sidebar data and the sidecar. `src/sidecar/server.mjs` launches the sidecar for existing installs. `web/` contains browser assets shared by the sidecar and the `dsh/` client bundle.
   - `src/hosts/job-stream.mjs` owns shared job streaming and control. `src/hosts/adapters/` maps host-specific commands, events and UI to this API; adapters must not import runtime, CLI or MCP internals directly.
4. **Hard Anti-Bloat Gates**: Every `.mjs` module must stay `<= 600` effective lines (`max-lines`), functions `<= 120` lines (`max-lines-per-function`), nesting `<= 4` (`max-depth`), cyclomatic complexity `<= 20` (`complexity`), with zero circular imports (`import-x/no-cycle`).
5. **Contract Stability**: Preserve CLI flags, job exit codes (`0/2/3/4/5`), `<= 8 KiB` bounded `observe` JSON, out-of-tree `~/.cospan/trajectories/` storage, public exports (`durationToMs`, `repoRoot`, `workspaceStateDir`, `parseCliArgs`, `JOB_EXIT_CODES`, `main`, and `cospan/flow` primitives), and stdio MCP behavior.

## Scenario Routing

Load only the guide for the phase you are in:

| When you are…                                                              | Read                                                                                                                          |
| :------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
| Setting up, running change-surface checks, labeling, or cutting a release  | [`CONTRIBUTING.md`](CONTRIBUTING.md)                                                                                          |
| Adding, updating, or retiring a harness or model shortcut/default          | [`CONTRIBUTING.md` (§5 Harness & Model Checklists)](CONTRIBUTING.md#5-harness-integration--model-checklists)                  |
| Writing tests, reusing helpers/fakes, or checking verification blind spots | [`tests/README.md`](tests/README.md)                                                                                          |
| Trimming diff bloat before review or planning architectural cleanup        | [`SIMPLIFY.md`](SIMPLIFY.md)                                                                                                  |
| Reviewing a PR (risk depth, core lenses, findings & convergence)           | [`REVIEW.md`](REVIEW.md)                                                                                                      |
| Filing an issue or writing a human-first PR description                    | [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE/) & [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) |

## Base Verification Gate

Run `npm run lint`, `npm run format:check`, and `npm test` before finishing any change. Run `npm run sync:bundles` to regenerate checked-in bundles (including `src/mcp/targets-metadata.mjs`) whenever target registrations, installer/skill templates, `src/mcp/`, `web/`, or `dsh/client-bridge.js` change.
