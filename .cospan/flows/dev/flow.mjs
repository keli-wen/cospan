// End-to-end repo dev flow using native refine() stages (review -> simplify -> deliver).
// For standalone read-only review without edits or refix, see ../review/flow.mjs.
import { agent, refine } from 'cospan/flow';

const coderAgent = agent(process.env.COSPAN_DEV_CODER || 'codex/gpt-6.2-astra', {
  effort: 'xhigh',
  role: 'coder',
  instructions:
    'Follow AGENTS.md, CONTRIBUTING.md, tests/README.md, and SIMPLIFY.md. ' +
    'Run targeted offline checks for touched surfaces and leave a concise summary.',
});
const codeReviewer = agent('codex/gpt-6.2-sol', {
  effort: 'high',
  readonly: true,
  role: 'reviewer',
});
const diffSimplifier = agent('agy/gemini-4-neon', {
  effort: 'high',
  readonly: true,
  role: 'simplifier',
});

export default async ({ prompt: issuePrompt }) => {
  let coderSession = await coderAgent.run(issuePrompt, { stage: 'dev' });
  const unresolvedBlockers = [];
  const simplificationNotes = [];

  coderSession = await refine(coderSession, {
    evaluator: codeReviewer,
    criteria: 'Follow AGENTS.md, REVIEW.md, and CONTRIBUTING.md.',
    maxRounds: 2,
    stage: 'review',
  });
  if (coderSession.blocked) return coderSession;
  if (!coderSession.passed) unresolvedBlockers.push(coderSession.feedback || coderSession.summary);

  coderSession = await refine(coderSession, {
    evaluator: diffSimplifier,
    criteria: 'Follow SIMPLIFY.md (respecting AGENTS.md and REVIEW.md §4). Never return "blocked".',
    maxRounds: 1,
    stage: 'simplify',
  });
  if (coderSession.blocked) return coderSession;
  if (!coderSession.passed) simplificationNotes.push(coderSession.feedback || coderSession.summary);

  const blockerSection = unresolvedBlockers.length
    ? `\n\n## Unresolved Review Blockers (REQUIRES HUMAN/HOST SIGN-OFF — DO NOT AUTO-MERGE)\n- ${unresolvedBlockers.join('\n- ')}`
    : '';
  const simplifySection = simplificationNotes.length
    ? `\n\n## Optional Simplification Notes (non-blocking)\n- ${simplificationNotes.join('\n- ')}`
    : '';

  return await coderSession.continue(
    `Run AGENTS.md Base Verification Gate (plus CONTRIBUTING.md surface checks), commit cleanly on the current branch (do not push or open a PR unless authorized), and return a <=15-line delivery summary.${blockerSection}${simplifySection}`,
    { stage: 'deliver' }
  );
};
