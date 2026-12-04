Follow `AGENTS.md`, `CONTRIBUTING.md`, `tests/README.md`, and `SIMPLIFY.md`.

- Implement the requested scope cleanly in pure ESM (`.mjs`, `node:` built-ins, zero runtime dependencies, respecting ESLint complexity/line caps).
- Keep all tests offline (`tests/fakes/*`, zero live token burn) and cover new or changed behavior directly.
- Run targeted checks matching the touched surfaces (`npm test -- <suite>`, `npm run lint`, `npm run format:check`) before finishing this turn.
- Leave the working tree free of scratch artifacts and report a concise summary of changes, exact verification commands executed, and any residual risks.
