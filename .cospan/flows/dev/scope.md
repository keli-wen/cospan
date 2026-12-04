Read `AGENTS.md` (and `CONTRIBUTING.md` only if relevant). Spend **at most 3–5 fast read/list operations** — do NOT read full implementation files or run test suites.

Assess whether the task prompt already has clear module boundaries, contract invariants, and non-goals:

1. **`action: "skip"` (default when the prompt is already concrete and well-scoped)**:
   - If target files/modules, expected behavior, and scope boundaries are already unambiguous (e.g., a focused bugfix or well-specified issue), return `action: "skip"` immediately with a one-sentence `reason`. Do not restate or pad an already clear spec.
2. **`action: "tighten"` (only when module placement, CLI/MCP contract ergonomics, or scope-creep risks are underspecified)**:
   - Return `action: "tighten"` with a concise `scopedConstraints` block (**strictly <= 15 bullet lines**) locking in:
     - **Canonical module ownership**: exact existing `src/` or `.cospan/` modules to update (respecting pure ESM `.mjs`, zero runtime deps, and `<= 600` line caps).
     - **Contract & cross-platform guardrails**: CLI exit codes (`0/2/3/4/5`), `<= 8 KiB` `observe`, Windows `windowsHide` / `.cmd` safety, or bundle sync (`install` / `sync:ui`).
     - **Explicit non-goals**: what NOT to build, abstract, or refactor in this task.
