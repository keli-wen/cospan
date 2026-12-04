---
name: jobs
description: Internal lifecycle reference for AxisCrossWeave detached jobs inside Codex.
user-invocable: false
---

# acw:jobs (Codex Host Protocol)

Use the `acw` MCP tools with `cwd` set to your active workspace root (state & trajectories live under `~/.acw/trajectories/`):
- `acw_wait` — block cleanly on a single `id` or batch WaitAll `ids: [...]` (batch when all parallel outputs are needed together; separate calls when runtimes are uneven and you want to act on whichever finishes first).
- `acw_observe` — bounded <= 8 KiB JSON progress snapshot without reading the full result body.
- `acw_continue` — continue a prior `job_id`'s native conversation thread (or `last: true`).
- `acw_result` — read the stored output of a finished `job_id`.
- `acw_cancel` — cancel a running `job_id`.
- `acw_status` — list recorded jobs for `cwd`.
- `acw_flow` — launch, list, or inspect traces of programmable cross-harness workflows.
