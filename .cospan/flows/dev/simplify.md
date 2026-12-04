Read and follow `SIMPLIFY.md` while strictly respecting `AGENTS.md` and `REVIEW.md` §4 scope boundaries.

- Inspect only newly written or modified code via `git diff <baseHead> -- <file>` (skip pure file moves and generated bundles).
- Check for write-only state, dead branches, single-use wrappers, speculative abstractions, or duplicated sources of truth (`SIMPLIFY.md` §3).
- Return `verdict: "pass"` immediately when the diff is already lean and idiomatic.
- Return `verdict: "revise"` ONLY when concrete cuts make the *same change* simpler and easier to verify without breaking public contracts or tests; cite exact `file:line` cuts in `feedback`.
- Never return `"blocked"` for style preferences. On confirmation checks (`round > 0`), verify only prior simplification items.
