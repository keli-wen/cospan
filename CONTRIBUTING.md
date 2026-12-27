# Contributing to Cospan

Cospan is designed to be developed and verified cleanly by **both human contributors and coding agents**. This guide defines the concrete engineering rules, offline test setup, and verification matrix required before opening a pull request.

> **For coding agents & reviewers:** Read [`AGENTS.md`](AGENTS.md) and this file before editing code, run a pre-review cleanup pass using [`SIMPLIFY.md`](SIMPLIFY.md), and apply [`REVIEW.md`](REVIEW.md) when reviewing or preparing high-risk changes. Follow the [Verification Matrix](#3-verification-matrix-for-agents--humans) for every surface you touch, and report actual observed outputs—never fabricated checkmarks—in the pull request body.

---

## 1. Local Setup

- **Runtime:** Node.js `>= 20.6` (Pure ESM `.mjs`, zero runtime `dependencies`).
- **Install dev tooling (linting & formatting only):**

```bash
npm ci
```

- **Run the baseline gate:**

```bash
npm run lint
npm run format:check
npm test
```

All tests in `npm test` run **100% offline with zero token burn** using deterministic fake CLI harnesses in [`tests/fakes/`](tests/fakes/). See [`tests/README.md`](tests/README.md) for domain layout, shared test helpers, verification tiers, and known blind spots.

---

## 2. Hard Engineering Rules

These rules are enforced by ESLint ([`eslint.config.mjs`](eslint.config.mjs)) and tests:

1. **Pure ESM & Zero Runtime Dependencies:** Target Node `>= 20.6` with `.mjs` modules, `node:` specifiers for built-ins, and explicit `.mjs` extensions on relative imports. Never add `"dependencies"` to `package.json` or leak dev tooling into `package.json` `"files"`.
2. **Thin Entrypoints & Modularity Gates:** Keep `src/cli.mjs` and `src/mcp/cospan-mcp.mjs` to dispatch/re-exports only. Every `.mjs` file must stay `<= 600` effective lines, functions `<= 120` lines, max nesting `<= 4`, cyclomatic complexity `<= 20`, line width `<= 100`, with zero circular imports (`import-x/no-cycle`).
3. **Contract Stability:** Preserve existing CLI flags, job exit codes (`0` done / `2` running / `3` error / `4` canceled / `5` attention), `<= 8 KiB` bounded `observe` JSON, out-of-tree `~/.cospan/trajectories/` state storage, public exports (`durationToMs`, `repoRoot`, `workspaceStateDir`, `parseCliArgs`, `JOB_EXIT_CODES`, `main`, and `cospan/flow` exports `agent`, `synthesize`, `orchestrate`, `refine`), and stdio MCP behavior.
4. **Cross-Platform Process Safety:** Every `spawn` / `spawnSync` call in `src/**/*.mjs` must pass `windowsHide: true` (asserted in [`tests/windows/process.test.mjs`](tests/windows/process.test.mjs)). Route external binary launches through `buildSpawnCommand()` in `src/runtime/targets/registry.mjs` so `.cmd` / `.bat` shims unwrap safely on Windows, and keep parsers CRLF-safe.
5. **Verbatim Model Shortcut Contract:** Host skill templates (`agy`, `codex`, `claude`, `dsh`, `grok`, and shared `delegate` references) must list shortcuts verbatim and never hardcode ephemeral full model version strings that go stale—let `src/runtime/targets/catalog.mjs`, `config.mjs`, and harness resolvers map shortcuts deterministically at runtime.
6. **Delta-Only Skill References:** Progressive-disclosure files under `skills/<target>/references/*.md` and `skills/delegate/references/<id>.md` (and their template renderers) should document only target-specific capabilities, setup, model/effort flags, permission limits, and resume support not already covered by `SKILL.md`. Keep them host-agnostic by default; split by host (`agy` / `mcp` / `win32`) only when dispatch mechanics genuinely diverge from `SKILL.md` (e.g., `$imagegen` writable output paths in `draw.md`).

---

## 3. Verification Matrix (For Agents & Humans)

Run the **Base Gate** on every PR, plus every row that matches the files you modified:

| Changed Surface                                                                                                                                                                                                                                                          | Required Verification & Evidence                                                                                                                                                                                                                   |
| :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Base Gate (every change)**                                                                                                                                                                                                                                             | `npm run lint`, `npm run format:check`, and `npm test` must all pass with 0 failures.                                                                                                                                                              |
| **Harnesses, target catalog, or binary discovery**<br>(`src/runtime/harnesses/*`, `src/runtime/targets/*`)                                                                                                                                                               | Base Gate + `npm run sync:bundles` (if `catalog.mjs` changed) + unit tests in `tests/harnesses/` (`npm test -- harnesses`) + `node bin/cospan.mjs doctor --check` (zero-token `--help` flag contract verification against locally installed CLIs). |
| **Installer, skills, or stdio MCP**<br>(`src/hosts/install/*.mjs`, `src/mcp/*`, `skills/*`, `.mcp.json`)                                                                                                                                                                 | Base Gate + `npm run sync:bundles` to regenerate checked-in bundles + re-run `npm run format:check` and `npm test -- hosts/mcp-install.test.mjs`.                                                                                                  |
| **Programmable workflows (`cospan-flow`)**<br>(`src/runtime/flow/*`, `src/cli/flow.mjs`, `src/mcp/flow-tool.mjs`)                                                                                                                                                        | Base Gate + flow suites in `tests/flow/` (`npm test -- flow`) backed by `tests/fakes/fake-flow-cli.mjs`. Run `npm run sync:bundles` if `src/hosts/install/flow-skill-template.mjs` or `src/mcp/flow-tool.mjs` changed.                             |
| **Sidebar UI or DSH client bundle**<br>(`web/*`, `src/hosts/sidebar/*`, `src/sidecar/server.mjs`, `dsh/*`)                                                                                                                                                               | Base Gate + `npm run sync:bundles` to regenerate `dsh/client.js` + `tests/hosts/` (`npm test -- hosts`). Note visual verification in PR when modifying CSS/layout.                                                                                 |
| **Process tree, state locking, workers, or Windows shims**<br>(`src/runtime/jobs/process-tree.mjs`, `src/runtime/jobs/state-lock.mjs`, `src/runtime/jobs/worker.mjs`, `src/runtime/jobs/worker-shared.mjs`, `src/cli/lifecycle.mjs`, `src/runtime/targets/registry.mjs`) | Base Gate + verify `tests/runtime/state-lock.test.mjs` & `tests/windows/` invariants. Confirm `Tests (Windows)` CI (`windows-latest`) passes once the PR is Ready for review (first-time external PRs still require maintainer CI approval).       |
| **CLI flags, subcommands, or help text**<br>(`src/cli.mjs`, `src/cli/*`)                                                                                                                                                                                                 | Base Gate + update `printHelp()` in `src/cli/args.mjs`, expose/update `src/mcp/{tools,flow-tool}.mjs` if applicable, and cover with tests in `tests/runtime/` or `tests/flow/`.                                                                    |

### Offline Fake vs. Live CLI Testing Policy

Never burn paid tokens in `npm test`. See [`tests/README.md`](tests/README.md) for the canonical rules on test placement, reusable helpers/fakes (`tests/helpers/`, `tests/fakes/fake-<id>.mjs`), target binary overrides, Windows temp-dir teardown safety, upstream `--help` mirroring, and opt-in live smoke reporting.

---

## 4. Issues & Pull Request Workflow

### Opening an Issue

Use the matching template in [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE/):

- **Bug Report** (`bug`): unexpected behavior, crashes, cross-platform or worktree bugs. Include `cospan doctor --check --json` output when relevant.
- **Feature Request / RFC** (`feature`): new capabilities, CLI/MCP ergonomics, or protocol improvements.
- **New Harness or Model Support** (`feature`, `harness`): adding a new target coding agent CLI or model/effort mapping.

### Real workflows this repo runs on itself

Cospan dogfoods two end-to-end dev tracks — [`.cospan/flows/dev-backend/flow.mjs`](.cospan/flows/dev-backend/flow.mjs) for core runtime/CLI work and [`.cospan/flows/dev-misc/flow.mjs`](.cospan/flows/dev-misc/flow.mjs) for sidebar UI/docs/mixed work — plus [`.cospan/flows/review/flow.mjs`](.cospan/flows/review/flow.mjs) for standalone read-only review + simplify:

![Cospan's two live dev workflows: dev-backend (Core · Runtime) and dev-misc (UI · Docs · Mixed)](assets/flow-dev-cards.png)

### Submitting a Pull Request

> **Default PR cadence:** branch/worktree from `master` → implement + [`SIMPLIFY.md`](SIMPLIFY.md) pass + local Base Gate → **1 round** of independent [`REVIEW.md`](REVIEW.md) when high-risk → fix blockers and self-verify diff + gates → open PR, apply labels, and confirm CI (including `Tests (Windows)`).

1. Branch from `master` using a descriptive prefix (`feat/...`, `fix/...`, `chore/...`, `docs/...`). Never commit directly to `master`.
2. Keep each PR focused on one logical change and use Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `chore(scope): ...`).
3. Before opening the PR, run a short PR-scoped pass against [`SIMPLIFY.md`](SIMPLIFY.md) to remove dead state, redundant internal checks, and single-use wrappers, then re-verify.
4. Check [`REVIEW.md`](REVIEW.md) to match review depth to your change's risk (align on boundaries pre-code for new control surfaces or harnesses; run an independent fresh-context review when changing job status semantics, process trees, auth, or workspace isolation).
5. Fill out [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) for **human comprehension, not diff narration**:
   - Start with a plain-language **TL;DR** and a visual or concrete **Before → After** example so a reviewer understands the user-visible impact in 10 seconds (use a short real CLI/JSON snippet for literal I/O, a GitHub-native `mermaid` diagram for flows/routing/state transitions, or an uploaded PR image/screenshot for complex mechanisms or UI changes—avoid protocol pseudo-code; for agent-generated diagrams, prefer Codex `$imagegen` first, then Nano Banana, falling back to `mermaid`).
   - **Never narrate the diff** (no file-by-file summaries or internal function lists)—agents and reviewers inspect the git diff for implementation details; keep the PR body strictly to incremental value (intent, examples, non-obvious trade-offs/boundaries, linked issues, and verification).
   - Link related issues (`Fixes #N` / `Closes #N` / `Relates to #N`) and paste **actual observed verification results** (commands run, test pass/skip counts, and any manual/real-OS checks).
6. **Apply GitHub labels (`--label`) and assignees (`--assignee`) on every PR and issue:** pick one **Type** label (`bug`, `feature`, `docs`, `chore`, or `tracking`) plus every affected **Area** label (`core`, `harness`, `hosts`, `ADLC`)—for example, `bug,core` for a CLI runtime fix, `chore,docs,ADLC` for agent-automation or ADLC governance updates, or `chore` + all affected areas for a release PR. For PR assignees, assign the contributor (`--assignee <contributor>`); when a maintainer pushes follow-up edits directly onto an external PR, assign **both** the contributor and the maintainer.
7. Never commit local trajectory artifacts (`~/.cospan/`), `.env` files, or unrelated scratch directories.

---

## 5. Harness Integration & Model Checklists

### Adding a New Target Harness

Every target has **one authoritative registration** in [`src/runtime/targets/catalog.mjs`](src/runtime/targets/catalog.mjs), and target IDs for dispatch, configuration, discovery, doctor, CLI help, generated MCP metadata, Flow, and skill bundles derive from it automatically:

1. **Implement a flat adapter (`src/runtime/harnesses/<id>.mjs`):** Default to one file per harness and reuse `shared.mjs`, `stream-outcome.mjs`, and `src/runtime/observation.mjs` while keeping per-CLI argument construction, event parsing, failure detection, and resume behavior explicit.
   - Prefer native CLI defaults (`inherit`) for model and effort where possible; never copy credentials or assume desktop approvals carry into headless runs.
   - Validate permission behavior in code (`--readonly` intent vs `--restricted` sandbox enforcement) and never silently relax a requested protection.
   - Check terminal stream/JSON events when the upstream CLI can exit `0` on provider errors, and fail explicitly on unsupported capabilities (such as unsupported `--effort` or `continue`).
2. **Register metadata & wire the adapter:** Add the target entry to [`src/runtime/targets/catalog.mjs`](src/runtime/targets/catalog.mjs) (setting `availability`, `support: 'core' | 'best-effort'`, `skill: 'dedicated' | 'shared'`, `discovery`, `config`, `--help` `contracts`, `resume: { supported: true | false, flag? }`—which controls whether session IDs are persisted for `continue`/Flow/timeout attention—and concise `docs` fields including `permissionsNote`) and add the adapter to `ADAPTERS` in [`src/runtime/harnesses/index.mjs`](src/runtime/harnesses/index.mjs). New targets default to `support: 'best-effort'` and `skill: 'shared'` (routed via the shared `delegate` skill and generated `delegate/references/<id>.md`); promoting a target to a dedicated skill is an independent product decision.
   - **Core harnesses** maintain curated shortcuts and model ID mappings in the catalog. Follow the [model checklist](#model-update--retire-checklist) when updating them.
   - **Additional harnesses** should prefer native defaults and pass explicit model IDs through. If the CLI can list models, document the command in `docs.notes` for the generated reference. Use it on request or when existing mappings cannot resolve a model choice. Never guess IDs.
3. **Make the target easy to find.**
   - In both READMEs, list additional harnesses by name and target ID in the shared `delegate` section. Link each name to its generated reference. Reserve top-level plugin badges for core hosts.
   - Give every target a pixel SVG in [`assets/icons/`](assets/icons/). Register the same artwork under its target ID in `TARGET_PIXEL_SVGS` in [`web/cospan-icons.js`](web/cospan-icons.js). Check task cards and Flow steps at 16 px on light and dark backgrounds. Keep one shared `delegate` shortcut in the sidebar header.
4. **Sync generated bundles:** Run `npm run sync:bundles` to deterministically regenerate `src/mcp/targets-metadata.mjs`, `skills/`, `.codex-plugin/plugin.json`, `.mcp.json`, and `dsh/client.js` (never hand-edit generated files).
5. **Verify offline & against local CLI `--help`:** Add an offline fake CLI in `tests/fakes/` and tests covering flags, permissions, exit-0 provider errors, contract checks, and host/MCP routing; verify with `npm run lint`, `npm run format:check`, `npm test`, and `node bin/cospan.mjs doctor --check`.

### Model Update & Retire Checklist

Use this checklist for changes to maintained shortcuts, mappings, or defaults.

- **Add**: upstream ships a new model family/tier → add shortcut, mapping, effort metadata (if new), and tests.
- **Repoint**: same-line generational upgrade (e.g. `sol: gpt-6.1-sol → gpt-6.2-sol`) → keep the shortcut name stable and update its mapping (and defaults, if applicable).
- **Retire**: upstream removes a model with no 1:1 replacement → remove the dead shortcut from advertised lists and built-in mappings so unknown aliases pass through verbatim to the upstream CLI's real error instead of synthesizing a retired ID.

#### Must Update Together (No Half-Migrated State)

1. **Catalog & harness fallbacks (`src/runtime/targets/catalog.mjs` + harness fallbacks):** Update the target's `config.modelShortcuts`, `config.mappings`, `config.efforts` (if changed), and—whenever a retired model is currently a default—migrate `config.defaults` (`model` / `askModel`) and any harness fallback literal (e.g. `pickDefaultAgyBase` in `src/runtime/harnesses/agy.mjs`) **in the same PR**. Never leave bare `send` / `ask` pointing at a dead default.
2. **Host surfaces & deterministic bundles:** Run `npm run sync:bundles` to regenerate `src/mcp/targets-metadata.mjs` and `skills/*`, and sync the shortcut tables in `README.md` / `README.zh-CN.md`.
3. **Tests & upstream CLI verification:** Update pinned default assertions in `tests/harnesses/` and `tests/runtime/`; for retired shortcuts, assert verbatim pass-through **with `--effort`** (proving neither dead remapping nor synthesized `-low`/`-medium` suffixes); when introducing a new versioned model prefix, keep the anti-leak regex in `tests/hosts/mcp-install.test.mjs` current; confirm `tests/hosts/bundle-sync.test.mjs` and `tests/hosts/mcp-install.test.mjs` verify MCP metadata sync and shortcut coverage; verify live model IDs against the upstream CLI (e.g. `agy models`) and run `node bin/cospan.mjs doctor --check`.

#### Do Not Touch (Preserve Compatibility & History)

1. **Explicit full-ID effort parsing:** Keep `EFFORT_FAMILIES` / `VERSIONED_EFFORT_FAMILY_RE` in `src/runtime/harnesses/agy.mjs` intact so callers explicitly passing full model IDs (enterprise/older CLIs or custom configs) retain deterministic effort handling.
2. **Same-named shortcuts on other harnesses:** Scope every removal strictly to `<target>` (e.g. dropping `flash` from `agy` must never remove `flash` from `dsh` in `src/runtime/targets/catalog.mjs`, `skills/dsh/SKILL.md`, or `src/mcp/targets-metadata.mjs`).
3. **User config overrides:** Never block user-defined `mappings.<target>.<alias>` entries in `~/.cospan/config.json` or workspace configs.
4. **Historical release snapshots:** Never edit `docs/releases/v*.md` or `releases/assets/*` retroactively.
5. **Offline determinism:** Do not add runtime network/CLI model probing to model resolution; keep all resolution offline and deterministic.

---

## 6. Release Checklist

Follow this deterministic checklist when cutting a `vX.Y.Z` release (see [`docs/releases/README.md`](docs/releases/README.md) for header-image, contributor-acknowledgment, and upgrade-block conventions):

1. **Sync & branch:** Fast-forward `master` to `origin/master` and create `chore/release-vX.Y.Z`.
2. **Bump version across all 9 locations** (enforced by `tests/hosts/update-check.test.mjs`):
   - `package.json` and `package-lock.json` (both top-level `"version"` and `packages[""].version`)
   - `.antigravity-plugin/plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `.grok-plugin/plugin.json`, and `dsh/package.json`
   - Runtime version fallback literals in `src/mcp/cospan-mcp.mjs` and `src/runtime/targets/package-bin.mjs`
3. **Header illustration & release notes:**
   - Generate `releases/assets/cospan-X.Y.Z-overview.png` (`3:2` Pixel Blueprint, layout matched to release scope) via `cospan-codex` (`--effort low`), visually inspect the saved PNG for text and layout accuracy, and record the prompt metadata in `releases/assets/prompt.json`.
   - Audit external PR/commit contributors since the previous tag with `gh api repos/keli-wen/cospan/releases/generate-notes -f tag_name=vX.Y.Z -f previous_tag_name=vPREV --jq '.body'` (and cross-check `git log vPREV..HEAD` for `Co-authored-by` trailers).
   - Create `docs/releases/vX.Y.Z.md` (header image + `cospan-codex` attribution, `## Highlights`, `### What's New` with inline `by @<handle>` credits on external PRs, `## Validation`, `## Contributors` whenever non-maintainer PRs landed, and agent-first `## Upgrade` pinned to `vX.Y.Z`) and prepend the release to `docs/releases/README.md`.
4. **Verify & open the Release PR:**
   - Run `npm run sync:bundles` (which also refreshes `assets/badges/npm-cospan.svg`), `npm run lint`, `npm run format:check`, `npm test`, and `node bin/cospan.mjs doctor --check`.
   - Open `chore(release): cospan vX.Y.Z — <headline>` with labels `chore` + affected areas (`core`, `harness`, `hosts`, `ADLC`). Confirm `Tests (Windows)` CI passes before merging whenever the release includes runtime, lifecycle, locking, or OS-path changes.
5. **Tag & publish GitHub Release (after merge):**
   - Squash-merge the release PR, fast-forward `master`, and push an annotated tag:
     `git tag -a vX.Y.Z -m "cospan vX.Y.Z" && git push origin vX.Y.Z`
   - Publish the GitHub Release via `gh release create vX.Y.Z --title "cospan vX.Y.Z — <headline>" ...`, rewriting relative links (`releases/assets/...` to `https://raw.githubusercontent.com/keli-wen/cospan/vX.Y.Z/releases/assets/cospan-X.Y.Z-overview.png` and repo docs to `blob/vX.Y.Z/...`) so they render on GitHub's Releases page, and ending with `**Full Changelog**: https://github.com/keli-wen/cospan/compare/vPREV...vX.Y.Z`.
6. **Publish npm from the same release tag** (`v0.2.4+`):
   - Run `npm run verify:package` before tagging (pass an existing directory after `--` to keep the verified tarball with tag-pinned README image URLs).
   - Publishing a stable GitHub Release triggers [npm-publish.yml](.github/workflows/npm-publish.yml), which checks the tag/version, runs tests, and uploads `cospan-npm` (drafts and prereleases are skipped).
   - **First release only (`v0.2.4`)**: automated publish skips this tag. Download and unzip the `cospan-npm` artifact from the release run, confirm the package name is available, and publish manually with an authenticated npm account + 2FA:

     ```bash
     npm whoami --registry=https://registry.npmjs.org
     npm view cospan --registry=https://registry.npmjs.org
     npm publish ./cospan-0.2.4.tgz --access public --registry=https://registry.npmjs.org
     ```

   - Before the next stable release (and within two days of the first automated publish), configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions (`keli-wen/cospan`, workflow `npm-publish.yml`, no environment, publish permission) so subsequent stable releases publish the verified archive via OIDC.
   - Verify `npm view cospan@X.Y.Z version dist.integrity` and `npx --yes cospan@X.Y.Z --version`. Check the registry before retrying a failed publish. Published versions cannot be replaced.
