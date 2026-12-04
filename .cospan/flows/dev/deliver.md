Finalize delivery on the current branch:

1. Run the repository base verification gate (`npm run lint`, `npm run format:check`, `npm test`) plus any surface-specific checks required by `CONTRIBUTING.md` (`node bin/cospan.mjs install` if installer/skill templates or `src/mcp/` changed, `npm run sync:ui` if `src/ui/` or `dsh/client-bridge.js` changed, `node bin/cospan.mjs doctor --check` if drivers changed) so the branch is 100% green.
2. Commit all intended changes cleanly with clear commit message(s) and leave `git status` clean. Do NOT run `git push`, `gh pr create`, or `gh pr merge` unless explicitly authorized in the task prompt.
3. Output a concise final delivery report (<= 15 lines): branch, commit SHA(s), summary of changes, exact verification results, and — if any `Unresolved Review Blockers` were passed above — flag them prominently at the top as `NEEDS_HUMAN_REVIEW (DO NOT AUTO-MERGE)`.
