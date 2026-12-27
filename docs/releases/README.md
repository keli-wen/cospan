# Cospan Release Notes

Versioned release notes and visual release overviews live here.

## Releases

- **[v0.3.0](v0.3.0.md)** — Parameterized flows, task-aware reviews, Kiro CLI, saved results with `--output`, and a migration guide for scripts reading target JSON.
- **[v0.2.6](v0.2.6.md)** — Checkpointed `cospan flow continue` resume & narrower `blocked` verdicts, native Oh My Pi (`omp`) Agent Hub adapter, Gemini Helium default (`agy`) & Codex `persistent` effort with explicit `120m` ceiling contract, user-global `defaultEnv`/`env`, configurable `maxRetainedJobs` retention, and refreshed README/config docs.
- **[v0.2.5](v0.2.5.md)** — Modularized `web/` sidebar with bounded UI/font scaling (`Auto / 100%–150%`) and `preview:ui`, extensionless Windows Node `.cmd` shim unwrapping, Windows DSH ACL sandbox diagnostics, and side-effect-free `sync:bundles`.
- **[v0.2.4](v0.2.4.md)** — Standalone npm CLI and Flow library, PATH-aware CLI discovery, Windows job recovery, loopback proxy handling and Codex Astra 6.3.
- **[v0.2.3](v0.2.3.md)** — Unified `Session | All` sidebar with workspace-pinned repo accordion & cross-repo tracking, macOS `agy` startup serialization, monotonic Linux `/proc` process identity, native Codex `max`/`ultra` efforts, safe DSH route metadata preservation, atomic `sidecar.json` install, and split `dev-backend`/`dev-misc` workflows.
- **[v0.2.2](v0.2.2.md)** — DeepSeek Harness (`dsh`) automatic desktop-to-headless LLM/model profile inheritance & resume hints, unified 4-signal Stream Outcome Arbiter across all 5 harnesses, 2-level modular repository layout (`web/` + `src/{cli,mcp,runtime,hosts}`) with ESLint boundary zones, and stabilized macOS/Windows CI.
- **[v0.2.1](v0.2.1.md)** — Live flow topology view & history deletion in the unified sidebar, workspace-first `.cospan/flows/` with blocker-safe `refine()` loops and in-repo `dev`/`review` presets, Codex transient `Reconnecting...` stream recovery, and refreshed README visuals & FAQ.
- **[v0.2.0](v0.2.0.md)** — `cospan-flow`: programmable cross-harness workflows (`agent`, `synthesize`, `orchestrate`, `refine`) with zero host/DSL lock-in, native `.md` prompt imports, structured schema self-repair, stage bottleneck & Mermaid trace profiling (`cospan flow trace` & `trace.upsertIn`), transitive process-tree cancellation, and 5-harness host/MCP/sidebar integration.
- **[v0.1.4](v0.1.4.md)** — xAI Grok Build (5th harness & host plugin), inline `--wait`, and runtime hardening: full `grok` driver + `.grok-plugin/` bundle, single-command `send`/`continue`/`restart --wait`, atomic result-before-status writes, scroll-stable silent sidebar polling, `agy` default migration to `hydrogen`, and ADLC governance (`SIMPLIFY.md`, `REVIEW.md`, domain test runner).
- **[v0.1.3](v0.1.3.md)** — Batch WaitAll, cross-worktree `<job-id>` lookup, and future `agy` model families: `cospan wait <id1> <id2> ...` & MCP `ids`, sibling git worktree resolution for explicit job IDs, generalized Gemini/Claude effort resolution, and agent-first contributor templates.
- **[v0.1.2](v0.1.2.md)** — First-class Windows runtime & gated CI: native `.cmd` shim unwrapping, `stdin` prompt transport for `agy`, detached worker & NTFS `state.lock` hardening, and 55/55 `windows-latest` CI.
- **[v0.1.1](v0.1.1.md)** — Gemini 4 Neon is in: first-class `neon` shortcut and `low`/`medium`/`high`/`xhigh` effort resolution for Antigravity (`agy`).
- **[v0.1.0](v0.1.0.md)** — Initial public release: unified 4-harness async orchestration across Antigravity (`agy`), OpenAI Codex (`codex`), Claude Code (`claude`), and DeepSeek Harness (`dsh`).

## Release Header Image Convention

Cospan release headers use the **Pixel Blueprint** style (`3:2` landscape, `#F8F9FA` drafting dot-grid, stepped-pixel chamfered cards, `#3B35B5` / `#00C48C` / `#00B4FF` / `#D97757` palette) and are generated via **`cospan-codex`** (`codex` built-in `image_gen`), with prompts and style references tracked in [`../../releases/assets/prompt.json`](../../releases/assets/prompt.json).

**Layout follows the release, not a fixed 2×2 grid**: Pixel Blueprint locks the visual language (grid, pixel-chamfer frames, palette, typography), while each release picks the layout that fits its actual scope—`1×1` hero schematic for a single flagship capability, `1×2` split for two pillars or before/after, `1×3` / `1+2` bento for three highlights, or `2×2` when a release genuinely has four equal pillars.

Every release doc embeds its header image at a compact centered display width (`width="640"`, keeping the 3:2 overview crisp and above the fold on GitHub Releases rather than filling the entire viewport) with an attribution line directly beneath:

```html
<p align="center">
  <img
    src="../../releases/assets/cospan-X.Y.Z-overview.png"
    width="640"
    alt="cospan X.Y.Z overview"
  />
</p>

<p align="center">
  <em
    >Header illustration generated via
    <a href="../../skills/codex/SKILL.md"><code>cospan-codex</code></a
    >.</em
  >
</p>
```

## Release Contributors Section Convention

Whenever a release includes merged PRs (or git `Co-authored-by` credits) from contributors other than the repository maintainer:

1. **Audit contributors deterministically** before drafting notes so nobody is missed:
   ```bash
   gh api repos/keli-wen/cospan/releases/generate-notes \
     -f tag_name=vX.Y.Z -f previous_tag_name=vPREV --jq '.body'
   git log vPREV..HEAD --format="%h %an <%ae> %s%n%b"
   ```
2. **Attribute inline in `### What's New`**: append `by @<handle>` directly next to each external PR number (for example, `(#25 by @cdja390)`).
3. **Add `## Contributors` between `## Validation` and `## Upgrade`**: list each external PR contributor once with their merged PR numbers, marking first-time contributors with `(first contribution)` so GitHub's Releases page auto-links profiles and renders contributor avatars.
4. **Keep scope objective**: credit merged PR/commit contributors only (issue reporters are thanked in the fixing PR body rather than duplicated here), and omit `## Contributors` on maintainer-only releases. End every published GitHub Release with `**Full Changelog**: https://github.com/keli-wen/cospan/compare/vPREV...vX.Y.Z`.

## Release Upgrade Section Convention

Every release doc (and its corresponding GitHub Release body) ends with an agent-first `## Upgrade` section pointing coding agents at the raw [`docs/INSTALL_FOR_AGENTS.md`](../INSTALL_FOR_AGENTS.md) guide, followed by a collapsed `<details>` block with manual one-liners for all five hosts (`agy`, `claude`, `codex`, `dsh` pinned to `#<tag>`, `grok`):

````markdown
## Upgrade

> [!TIP]
> **Recommended — For coding agents:** Paste this into any coding agent to upgrade Cospan to `<tag>` and verify CLI contracts for your current harness automatically:
>
> ```text
> Read the raw text of https://raw.githubusercontent.com/keli-wen/cospan/master/docs/INSTALL_FOR_AGENTS.md
> (curl it — do not work from a summary) and follow it to upgrade Cospan to <tag> and verify it for the harness you are running in.
> Respond in the user's language.
> ```

<details>
<summary>Manual upgrade commands (agy / claude / codex / dsh / grok)</summary>

- **Antigravity (`agy`)**: `git -C ~/.cospan/repo pull --ff-only && node ~/.cospan/repo/bin/cospan.mjs install --host agy`
- **Claude Code (`claude`)**: `claude plugin marketplace update cospan && claude plugin update cospan@cospan`
- **OpenAI Codex (`codex`)**: `codex plugin marketplace upgrade && codex plugin add cospan@cospan`
- **DeepSeek Harness (`dsh`)**: `dsh plugin --profile desktop add 'github:keli-wen/cospan#<tag>'`
- **Grok Build (`grok`)**: `grok plugin update cospan`

Restart Claude Code, Codex, or Grok Build after upgrading, then run `node <cospan-root>/bin/cospan.mjs doctor --check` (zero tokens).

</details>
````
