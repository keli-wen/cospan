# Using Claude Models on `agy` (`opus` / `sonnet`)

Use the standard dispatch, wait, and continue flow in `SKILL.md`. Claude models hosted through `agy` (`opus`, `sonnet`) have tighter quota than Gemini models (`helium`, `hydrogen`, `carbon`, `neon`), so spend their turns on reasoning and judgment rather than blind repo-wide search.

- **Share known pointers upfront without handcuffing the model**: When you already know relevant file paths, symbols, diffs, error outputs, or constraints, pass them upfront (e.g. via `--prompt-file` or a concise prompt brief) so the model can start reading directly—still leave it free to inspect callers or adjacent files whenever needed.
- **Optional `helium` info collection (heuristic, not mandatory)**: For an unfamiliar or wide area of the repo, you *may* run a quick read-only `helium` pass (`--readonly` / `readonly: true`) first to gather raw facts (relevant `file:line` pointers, call paths, verbatim diffs/errors). Keep any pre-collected brief **strictly factual and neutral**—avoid injecting diagnoses, claims, or preferred conclusions that could anchor or bias `opus`/`sonnet`. When the scope is small or subtle, skip the extra hop and let `opus`/`sonnet` read the files directly.
- **Scope, effort & continuation**:
  - Pass `opus` or `sonnet` verbatim; supported effort is `low`, `medium` (default), or `high` (`xhigh` applies only to `neon`, `helium`, and `hydrogen`).
  - Prefer read-only mode (`--readonly` / `readonly: true`) when you mainly need design judgment, root-cause analysis, or review; use default writable mode for focused edits.
  - Follow up in the same thread via `continue` with delta instructions instead of restarting cold with repeated context.
