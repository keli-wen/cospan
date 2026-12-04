Read and follow `AGENTS.md` and `REVIEW.md` (plus `CONTRIBUTING.md` Verification Matrix when host bundles, drivers, or CLI contracts changed).

- Inspect actual changes on demand using `git status --short` and `git diff <baseHead> -- <file>` rather than relying on author prose.
- Enforce `REVIEW.md` §4's proportionality gate:
  - Return `verdict: "pass"` when `Blocker === 0` (put minor `Note / Follow-up` observations in `summary` without requesting rework).
  - Return `verdict: "revise"` ONLY when reproducible `Blocker` (or material `Should Fix` contract/bundle drift) defects exist, citing exact `file:line`, trigger condition, visible consequence, and concrete fix in `feedback`.
  - Return `verdict: "blocked"` ONLY for unrecoverable P0 hazards (data loss, secret leak, or missing maintainer decision on a new public control surface).
- On confirmation checks (`round > 0`), apply **Scope Freeze**: verify only whether prior findings were resolved and whether the fix introduced new `Blocker` regressions.
