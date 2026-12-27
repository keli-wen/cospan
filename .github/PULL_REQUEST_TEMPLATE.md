## TL;DR

<!--
  WRITING RULES (for humans & coding agents):
  - The PR body is for a human reviewer scanning in 10 seconds — agents and code reviewers read the git diff for implementation details.
  - NEVER narrate the diff (no file-by-file recaps, no listing internal function/helper names). If a sentence only repeats what the diff already shows, delete it.
  - Explain in 2–4 plain sentences: what problem or limitation exists today, and what behaves differently for the user/caller after this PR.
-->

### Example (Before → After)

<!--
  Choose the clearest representation for the change (never fall back to hand-wavy protocol pseudo-code):
  - Concrete CLI/JSON I/O delta → short real command/output snippet.
  - Clear flow, routing, or state-transition delta → GitHub-native ```mermaid diagram.
  - Complex multi-component mechanism or UI delta → attach a clear Before → After diagram image or screenshot directly in the PR description (GitHub attachment; do not commit one-off PR images to the repo).
    For agent-generated diagrams: prefer Codex `$imagegen` first, then Nano Banana; if neither is available (or Mermaid already communicates it cleanly), use ```mermaid instead of pseudo-code.
  (Delete this subsection only for pure internal chores with zero user-visible or workflow-visible delta.)
-->

```text
# Replace with a short real I/O snippet, a mermaid diagram, or an uploaded Before → After image/screenshot
```

## Trade-offs & Boundaries (Optional)

<!--
  Include ONLY non-obvious context that the diff alone cannot show:
  - Why this approach over an alternative
  - Intentional non-goals, edge-case boundaries, or compatibility caveats
  Delete this section if there is nothing non-obvious to flag.
-->

## Linked Issues

<!-- Use `Fixes #123`, `Closes #123`, or `Relates to #123` (or `N/A` for standalone chores). -->

- Relates to #

## Verification

<!-- Paste actual observed results (exit status, pass/skip counts). Never check a box without running it. See CONTRIBUTING.md for the full change-surface verification matrix. -->

- [ ] `npm run lint`
- [ ] `npm run format:check`
- [ ] `npm test` _(pass/skip counts: `...`)_
- [ ] `npm run sync:bundles` _(required if `src/hosts/install/`, `skills/`, `src/mcp/`, `web/`, or `dsh/client-bridge.js` changed)_
- [ ] `node bin/cospan.mjs doctor --check` _(zero-token CLI contract check, required if harnesses/targets changed)_
- [ ] `Tests (Windows)` CI (`windows-latest`) green _(runs automatically once PR is Ready for review; first-time external PRs require maintainer CI approval)_

**Observed notes / manual checks:**

-

## Contract & Scope Checklist

- [ ] Pure ESM `.mjs`, zero runtime `dependencies`, and `package.json` `"files"` clean
- [ ] Preserves existing CLI flags, job exit codes (`0/2/3/4/5`), `<= 8 KiB` `observe` bound, and public exports
- [ ] New or changed behavior is covered by offline tests (`tests/fakes/*`; zero live token burn in `npm test`)
- [ ] Updated docs / help text / MCP schemas if user-facing behavior changed
