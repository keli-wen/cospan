import { formatTargetList, listActiveTargetIds } from '../../runtime/targets/catalog.mjs';
import { BUILTIN_CONFIG } from '../../runtime/targets/config.mjs';
import { stripAgyEffortSuffix } from '../../runtime/harnesses/agy.mjs';
import { cliCommandPrefix, COSPAN_BIN_PATH } from '../../runtime/targets/package-bin.mjs';

const agyBaseModel = (shortcut) =>
  stripAgyEffortSuffix(BUILTIN_CONFIG.mappings.agy[shortcut] || shortcut);
const AGY_NEON_MODEL = agyBaseModel('neon');
const CODEX_SOL_MODEL = BUILTIN_CONFIG.mappings.codex.sol || BUILTIN_CONFIG.defaults.codex.model;
const CLAUDE_SONNET_MODEL = agyBaseModel('sonnet');
const GROK_BUILD_MODEL = BUILTIN_CONFIG.mappings.grok?.build || 'grok-4.7';

const FLOW_EXAMPLE_SNIPPET = [
  '```js',
  "import { agent, refine } from 'cospan/flow';",
  '',
  '// Optional progressive-disclosure metadata (L0: flow list, L1: flow info <name>):',
  'export const meta = {',
  "  description: 'Dev pipeline: dev -> review -> simplify -> deliver.',",
  '  guidance:',
  "    'Use default coder for scoped tasks; pass --param coder=codex/astra for complex work.',",
  '  params: {',
  `    coder: 'agy/${AGY_NEON_MODEL}',`,
  "    coderEffort: 'high',",
  `    reviewer: 'codex/${CODEX_SOL_MODEL}',`,
  `    simplifier: 'agy/${AGY_NEON_MODEL}',`,
  "    evalEffort: 'high',",
  '  },',
  '};',
  '',
  'export default async ({ prompt: issuePrompt, params, cwd, trace }) => {',
  '  const coderAgent = agent(params.coder, {',
  '    effort: params.coderEffort,',
  "    instructions: 'Follow AGENTS.md and run targeted checks before finishing.',",
  '  });',
  '  const codeReviewer = agent(params.reviewer, { effort: params.evalEffort, readonly: true });',
  '  const diffSimplifier = agent(params.simplifier, {',
  '    effort: params.evalEffort,',
  '    readonly: true,',
  '  });',
  '',
  "  let coderSession = await coderAgent.run(issuePrompt, { stage: 'dev' });",
  '  const unresolvedBlockers = [];',
  '  const simplificationNotes = [];',
  '',
  '  coderSession = await refine(coderSession, {',
  '    evaluator: codeReviewer,',
  "    criteria: 'Follow REVIEW.md.',",
  '    maxRounds: 2,',
  "    stage: 'review',",
  '  });',
  '  if (coderSession.blocked) return coderSession; // halt only for external prerequisites',
  '  if (!coderSession.passed) {',
  '    unresolvedBlockers.push(coderSession.feedback || coderSession.summary);',
  '  }',
  '',
  '  coderSession = await refine(coderSession, {',
  '    evaluator: diffSimplifier,',
  "    criteria: 'Follow SIMPLIFY.md.',",
  '    allowBlocked: false,',
  '    maxRounds: 1,',
  "    stage: 'simplify',",
  '  });',
  '  if (!coderSession.passed) {',
  '    simplificationNotes.push(coderSession.feedback || coderSession.summary);',
  '  }',
  '',
  '  const blockerSuffix = unresolvedBlockers.length',
  '    ? `\\n\\n## Unresolved Review Blockers (Requires Human/Host Sign-Off — Do Not Auto-Merge)' +
    "\\n- ${unresolvedBlockers.join('\\n- ')}`",
  "    : '';",
  '  const simplifySuffix = simplificationNotes.length',
  '    ? `\\n\\n## Optional Simplification Notes (non-blocking)' +
    "\\n- ${simplificationNotes.join('\\n- ')}`",
  "    : '';",
  '  const openPrPrompt =',
  '    `Run verification checks and open the PR.${blockerSuffix}${simplifySuffix}`;',
  "  const publishedSession = await coderSession.continue(openPrPrompt, { stage: 'pr' });",
  '  // Best-effort post-step: attach trace.upsertIn(prBody) via JS/gh after `pr` finishes',
  '  return publishedSession;',
  '};',
  '```',
].join('\n');

const CORE_FLOW_PRINCIPLES =
  `## Core Flow Principles\n\n` +
  `1. **Default to \`<workspace>/.cospan/flows/<name>/\` when authoring flows**: Save any ` +
  `workflow that references repo docs, verification gates, or branch conventions ` +
  `(\`AGENTS.md\`, \`REVIEW.md\`, \`SIMPLIFY.md\`, test commands) inside ` +
  `\`<workspace>/.cospan/flows/<name>/flow.mjs\` so it stays version-controlled and shared ` +
  `with the repo (workspace flows automatically shadow same-named global flows). Reserve ` +
  `\`~/.cospan/flows/<name>/\` strictly for personal, repo-agnostic utilities.\n` +
  `2. **Keep \`.mjs\` pure orchestration & never hardcode repo docs or task checklists**: ` +
  `Reference repo-native guides directly via path pointers (\`Follow AGENTS.md\`, ` +
  `\`Follow REVIEW.md\`, \`Follow SIMPLIFY.md\`)—never restate them into duplicate wrapper ` +
  `\`.md\` files, and never hardcode single-issue acceptance checklists inside ` +
  `\`refine({ criteria })\` (keep \`criteria\` reusable across tasks; put task specifics in ` +
  `\`--prompt\`). Only colocate a \`.md\` file alongside \`flow.mjs\` for genuinely ` +
  `flow-specific prompt text and import it via \`import taskPrompt from './task.md'\` ` +
  `(\`.md\` and \`.txt\` resolve to UTF-8 strings natively).\n` +
  `3. **Self-describing progressive disclosure & params (\`export const meta\`)**: ` +
  `Expose replaceable stage models and knobs via a static \`export const meta = { description, ` +
  `guidance, params }\` literal so passive discovery (\`flow list\` / \`flow info <name>\`) ` +
  `never executes flow code (plain default strings or \`{ default?, description?, required? }\` ` +
  `in \`params\`; put incremental **how-to-use / when-to-escalate** judgment in \`guidance\`—` +
  `skip redundant boilerplate for self-evident defaults). Before launching or authoring a flow, ` +
  `run \`flow list\` (L0) and \`flow info <name>\` (L1), and swap models via repeatable ` +
  `\`--param k=v\` (or MCP \`params\`) instead of duplicating \`flow.mjs\`.\n` +
  `4. **Progressive disclosure over prompt stuffing**: Pass compact L0 pointers/manifests ` +
  `(issue ID, \`baseHead\`, changed/untracked file list, \`diff --stat\`) and let agents ` +
  `fetch diffs and files via commands on demand instead of pasting raw diffs or full ` +
  `manuals.\n` +
  `5. **Closed session pipelines — when to reuse vs. start fresh**: Chain ` +
  `\`let coderSession = await coderAgent.run(...); coderSession = await refine(coderSession, ` +
  `...); return await coderSession.continue(...)\` directly with zero wrapper unwrapping. ` +
  `**Reuse a session** (\`.continue()\` / \`refine()\`) when the same worker iterates on its ` +
  `own changes (\`dev -> fix -> simplify -> deliver\`) or an evaluator re-checks prior findings ` +
  `on confirmation rounds—preserving edit history, reasoning, and verification state without ` +
  `re-reading the repo. **Start a fresh session** (\`agent.run()\`) for independent evaluation ` +
  `or review (avoids author anchoring and confirmation bias), when switching models/roles or ` +
  `entering an unrelated phase where prior chatter pollutes context, or for parallel read-only ` +
  `lenses.\n` +
  `6. **Occam's Razor on primitives**: Use plain JS \`await\` / \`if\` / \`Promise.all\` ` +
  `for simple chaining, branching, and fan-out; reach for \`synthesize\`, \`orchestrate\`, ` +
  `or \`refine\` only when blind deliberation, dynamic fan-out, or stateful ` +
  `evaluation-optimization loops add real value.\n` +
  `7. **Let \`criteria\` own acceptance; reserve \`blocked\` for external prerequisites**: ` +
  `\`refine()\` is domain-agnostic—\`criteria\` defines what must be fixed (\`revise\`) vs ` +
  `what is optional (\`pass\`), while \`blocked\` is reserved strictly for external halts ` +
  `the worker cannot resolve directly (missing human decision, credentials, or contradictory ` +
  `requirements). When a required \`refine()\` loop exhausts \`maxRounds\` with unmet findings ` +
  `still open, keep the deliverable moving but surface them prominently for human/host sign-off ` +
  `rather than silently dropping them. Reserve non-blocking notes strictly for optional passes ` +
  `such as \`simplify\` (\`allowBlocked: false\`, \`maxRounds: 1\`).\n` +
  `8. **Parallelize independent work; chain dependent passes**: Fan out genuinely ` +
  `independent read-only lenses (via \`Promise.all\` or \`synthesize\`, e.g. a standalone ` +
  `multi-lens review report) and partition parallel writers by core conflict domain ` +
  `instead of serializing unrelated work. Keep dependent review-fix passes (e.g. ` +
  `correctness \`review\` -> post-fix \`simplify\`) cleanly chained with native ` +
  `\`refine()\` instead of hand-rolling custom JS evaluators around LLM agents.\n` +
  `9. **Verify locally before external side effects**: Run fast targeted checks during ` +
  `iteration, then complete full gates and isolated interactive/smoke verification ` +
  `*before* preview deployments, PR publication, or external notifications so defects ` +
  `are caught before triggering repeated build-and-deploy cycles.\n` +
  `10. **Keep machine facts out of LLM copy-paste**: Prefer deterministic tool/JS ground ` +
  `truth over asking LLMs to transcribe structured payloads or regex-parsing their ` +
  `prose—\`refine()\` builds L0 git manifests automatically, and post-step telemetry ` +
  `(such as attaching \`trace.toMarkdown()\` / \`trace.upsertIn(body)\` to a PR/MR via ` +
  `\`gh pr edit\`) should run in best-effort JS (\`try/catch\`) *after* the publishing ` +
  `turn finishes so the timeline is complete, verbatim, and never fails delivery.\n` +
  `11. **Self-evident, unabbreviated names in \`.mjs\`**: Since \`.mjs\` has no static type ` +
  `annotations, avoid abbreviations or vague names (\`work\`, \`task\`, \`note\`, \`res\`) ` +
  `in the core loop—name agents by role (\`coderAgent\`, \`codeReviewer\`, ` +
  `\`diffSimplifier\`), resumable handles \`...Session\` (\`coderSession\`), model inputs ` +
  `\`...Prompt\` / \`...Instructions\` (\`issuePrompt\`, \`openPrPrompt\`), and intermediate ` +
  `data by full domain nouns (\`unresolvedBlockers\`).\n\n`;

function renderPrimitivesBody() {
  return (
    `## Resume a flow\n\n` +
    `Use \`cospan flow continue <flow-id> [--prompt "<decision>"] [--extra-rounds <n>] ` +
    `[--wait]\` to retry an interrupted step or resume a flow that halted on \`blocked\` or ` +
    `an exhausted \`refine()\` stage under the same flow ID. A decision goes to both coder and ` +
    `evaluator, and completed turns reuse their checkpointed sessions (keep other JS side ` +
    `effects idempotent). If the flow script changed or the flow already completed past its ` +
    `final stage, start a new flow or continue a child job directly with ` +
    `\`cospan continue --id <job-id>\`.\n\n` +
    `## Four Orthogonal Primitives ` +
    `(\`import { agent, synthesize, orchestrate, refine } from 'cospan/flow'\`)\n\n` +
    `Mapped directly to Anthropic's effective agent workflow patterns:\n\n` +
    `1. **\`agent('<harness>/<model-id>', options)\` (Chaining / Routing / Parallelism)**: ` +
    `Stateless preset using globally unique \`<harness>/<exact-model-id>\` (e.g. ` +
    `\`codex/${CODEX_SOL_MODEL}\`, \`agy/${AGY_NEON_MODEL}\`, ` +
    `\`claude/${CLAUDE_SONNET_MODEL}\`, ` +
    `\`dsh/<provider>/<model>\`, \`grok/${GROK_BUILD_MODEL}\`), with optional \`{ effort, ` +
    `readonly, timeout, cwd, ` +
    `instructions, description, schema, role }\`. Compose with plain JS \`await\`, \`if\`, ` +
    `\`Promise.all\`, and \`session.touches(globs)\`. Calling \`await coderAgent.run(prompt, ` +
    `turnOpts?)\` (optionally passing \`{ cwd }\` for worktree-isolated parallelism) returns a ` +
    `resumable \`Session\` (\`{ text, data, resumable, cwd, baseHead, touchedFiles, ` +
    `touches(globs), diff, turnDiff, continue(nextPrompt, turnOpts?) }\`).\n` +
    `2. **\`synthesize(prompt, { agents, synthesizer, stage? })\` ` +
    `(Blind Parallel Analysis & Synthesis)**: Runs \`agents\` independently in parallel under ` +
    `\`readonly: true\`, then synthesizes consensus and trade-offs via \`synthesizer\`.\n` +
    `3. **\`orchestrate(prompt, { lead, workers, isolation?, stage? })\` ` +
    `(Dynamic Orchestrator-Workers)**: Pass \`workers: { explorer: explorerAgent, ` +
    `coder: coderAgent }\` (or \`{ agent, description }\` entries to populate the lead's ` +
    `Worker Selection Table); \`lead\` dynamically spawns \`0..N\` parallel workers via ` +
    `\`cospan flow spawn\` and collects batches via \`cospan wait <id1> <id2> ...\`, ` +
    `returning \`lead\`'s resumable \`Session\` (\`leadSession\`) so subsequent \`refine()\` ` +
    `or \`.continue()\` talks directly to \`lead\` while retaining access to the worker ` +
    `roster. \`isolation\` (\`"auto"\` default | \`"shared"\` | \`"worktree"\`) is a ` +
    `prompt-level coordination suggestion injected into \`lead\` (not runtime-enforced).\n` +
    `4. **\`refine(session, { evaluator, criteria?, maxRounds = 2, stage? })\` ` +
    `(General \`Session -> Session\` Evaluator-Optimizer)**: Accepts any \`Session\` handle ` +
    `(\`agent.run\`, \`orchestrate\`, or prior \`refine\`) and returns a chainable \`Session\` ` +
    `with \`.passed\`, \`.blocked\`, \`.verdict\` (\`'pass' | 'revise' | 'blocked'\`), ` +
    `\`.rounds\` (fix cycles executed, \`0..=maxRounds\`), \`.summary\`, \`.feedback\`, and ` +
    `\`.evaluations\`. \`evaluator\` accepts an \`agent(...)\` preset (\`readonly: true\`, ` +
    `bounded \`## Task\` excerpt on a new evaluator, retained \`## Criteria\` on confirmation ` +
    `rounds, L0 git workspace pointer with \`baseHead\`, and evaluator session reuse via ` +
    `\`.continue()\`) or a JS function ` +
    `\`(session, { round, stage, criteria, task, manifest }) => { pass, summary?, feedback? }\` ` +
    `for deterministic shell/test checks. Set \`maxRounds: 0\` for one-shot ` +
    `evaluation without rework. Set \`allowBlocked: false\` to accept only \`pass\` and ` +
    `\`revise\` in the schema and JS evaluator (default \`true\` permits all three).\n\n` +
    CORE_FLOW_PRINCIPLES +
    `## Chainable Example (\`.cospan/flows/dev/flow.mjs\`)\n\n` +
    `${FLOW_EXAMPLE_SNIPPET}\n`
  );
}

const FLOW_STORAGE_NOTE =
  'Run saved flows — workspace-first (`<workspace>/.cospan/flows/<name>/flow.mjs`, ' +
  'default for repo workflows and shadowing global `~/.cospan/flows/<name>/flow.mjs`, ' +
  'or single-file `<name>.mjs`) — or pass an explicit `.mjs` file / flow directory path';

export function renderAgyFlowSkill({
  cospanBin = COSPAN_BIN_PATH,
  platform = process.platform,
} = {}) {
  const cmd = cliCommandPrefix(cospanBin);
  const useInlineWait = platform === 'win32';
  const targetList = formatTargetList(listActiveTargetIds(), { quote: '`', conjunction: 'and' });
  const desc =
    'Programmable cross-harness workflows (`cospan-flow`). ' +
    `Orchestrate ${targetList} with \`agent\`, \`synthesize\`, ` +
    '`orchestrate`, and `refine` primitives out-of-process without bloating host context.';
  const launchSection = useInlineWait
    ? `## Launch & Collect (Windows Single-Command, Zero Polling)\n\n` +
      `- List presets (L0): \`${cmd} flow list\` | Inspect guidance & params (L1): ` +
      `\`${cmd} flow info <name>\`\n` +
      `- Start & collect in one command (\`WaitMsBeforeAsync: 500\`, then end turn): ` +
      `\`${cmd} flow <name-or-path> --wait --prompt "<prompt>" [--param k=v...]\` ` +
      `(keeps the flow worker alive inside Antigravity's Windows Job Object and exits ` +
      `with the report + bottleneck footer; never split \`flow\` / \`flow continue\` and ` +
      `\`wait\` across separate \`run_command\` calls on Windows — pass \`--wait\` on ` +
      `\`${cmd} flow continue <flow-id> --wait\` too)\n` +
      `- Peek or cancel tree: \`${cmd} observe <flow-id>\` / \`${cmd} cancel <flow-id>\`\n` +
      `- Stage profile & PR diagram: \`${cmd} flow trace [<flow-id>] [--markdown|--json]\`\n\n`
    : `## Launch & Collect (Detached, Zero Polling)\n\n` +
      `- List presets (L0): \`${cmd} flow list\` | Inspect guidance & params (L1): ` +
      `\`${cmd} flow info <name>\`\n` +
      `- Start detached flow: \`${cmd} flow <name-or-path> --prompt "<prompt>"\` ` +
      `(pass \`--param k=v\` to override params; prints \`Flow flow-xxxx started\`)\n` +
      `- Collect using background \`wait\` (\`WaitMsBeforeAsync: 500\`), then end turn: ` +
      `\`${cmd} wait <flow-id> --timeout 60m\` (or pass \`--wait\` on \`flow\` to submit and ` +
      `wait in one command)\n` +
      `- Peek or cancel tree: \`${cmd} observe <flow-id>\` / ` +
      `\`${cmd} cancel <flow-id>\`\n` +
      `- Stage profile & PR diagram: \`${cmd} flow trace [<flow-id>] [--markdown|--json]\` ` +
      `(every completed flow also appends a bottleneck profile footer automatically)\n\n`;
  return (
    `---\nname: cospan-flow\ndescription: ${desc}\n---\n\n` +
    `# cospan-flow — Cross-Harness Programmable Workflows\n\n` +
    `${FLOW_STORAGE_NOTE} for multi-step orchestration.\n\n` +
    launchSection +
    renderPrimitivesBody()
  );
}

export function renderCodexFlowSkill({ cospanBin = COSPAN_BIN_PATH } = {}) {
  const cmd = cliCommandPrefix(cospanBin);
  const desc =
    'Programmable cross-harness workflows via cospan (`cospan_flow` MCP ' +
    'or `cospan flow` CLI) using `agent`, `synthesize`, `orchestrate`, and `refine` primitives.';
  return (
    `---\nname: flow\ndescription: ${desc}\n---\n\n` +
    `# $cospan:flow — Cross-Harness Programmable Workflows\n\n` +
    `${FLOW_STORAGE_NOTE} via \`cospan_flow\` (preferred) or CLI:\n\n` +
    `- **MCP**: \`cospan_flow({ cwd, list: true })\` / \`cospan_flow({ cwd, info: "<name>" })\` ` +
    `-> \`cospan_flow({ cwd, flow: "<name-or-path>", params: { ... }, prompt: "<prompt>" })\` ` +
    `-> \`cospan_wait({ cwd, id: "<flow-id>", timeout: "30m" })\`\n` +
    `- **Resume**: \`cospan_flow({ cwd, continue: "<flow-id>", prompt: "<decision>" })\` ` +
    `(optional \`extra_rounds\` and \`timeout\`)\n` +
    `- **CLI fallback**: \`${cmd} flow <name-or-path> --prompt "<prompt>" [--param k=v...]\` -> ` +
    `\`${cmd} wait <flow-id> --timeout 30m\` (profile: \`${cmd} flow trace [<flow-id>] ` +
    `[--markdown|--json]\`)\n\n` +
    renderPrimitivesBody()
  );
}
