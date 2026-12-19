// Track: misc (web/ & dsh/ sidebar UI, docs, assets, mixed full-stack)
// Pipeline: Neon dev -> Neon simplify (<=1 fix, non-blocking) -> Sol review (<=2 fixes, Scope Freeze) -> deliver
import { agent, refine } from 'cospan/flow';

const coderAgent = agent(
  process.env.COSPAN_DEV_MISC_CODER || process.env.COSPAN_DEV_CODER || 'agy/gemini-4-neon',
  {
    effort: process.env.COSPAN_DEV_MISC_EFFORT || process.env.COSPAN_DEV_EFFORT || 'high',
    role: 'coder',
    instructions:
      'Follow AGENTS.md, CONTRIBUTING.md, tests/README.md, and SIMPLIFY.md. ' +
      'Run targeted offline checks (and `npm run sync:ui` whenever web/ or dsh/client-bridge.js changes) and leave a concise summary.',
  }
);
const diffSimplifier = agent('agy/gemini-4-neon', {
  effort: 'high',
  readonly: true,
  role: 'simplifier',
});
const codeReviewer = agent('codex/gpt-6.2-sol', {
  effort: 'high',
  readonly: true,
  role: 'reviewer',
});

export default async ({ prompt: issuePrompt }) => {
  let coderSession = await coderAgent.run(issuePrompt, { stage: 'dev' });
  const simplificationNotes = [];
  const unresolvedBlockers = [];

  coderSession = await refine(coderSession, {
    evaluator: diffSimplifier,
    criteria: 'Follow SIMPLIFY.md (respecting AGENTS.md and REVIEW.md §4).',
    allowBlocked: false,
    maxRounds: 1,
    stage: 'simplify',
  });
  if (!coderSession.passed) simplificationNotes.push(coderSession.feedback || coderSession.summary);

  coderSession = await refine(coderSession, {
    evaluator: codeReviewer,
    criteria:
      'Follow AGENTS.md, REVIEW.md, and CONTRIBUTING.md. ' +
      'Enforce REVIEW.md §4 Scope Freeze on round > 0 (verify prior blockers and check fix lines for regressions without peeling secondary nits).',
    maxRounds: 2,
    stage: 'review',
  });
  if (coderSession.blocked) return coderSession;
  if (!coderSession.passed) unresolvedBlockers.push(coderSession.feedback || coderSession.summary);

  const blockerSection = unresolvedBlockers.length
    ? `\n\n## Unresolved Review Blockers (REQUIRES HUMAN/HOST SIGN-OFF — DO NOT AUTO-MERGE)\n- ${unresolvedBlockers.join('\n- ')}`
    : '';
  const simplifySection = simplificationNotes.length
    ? `\n\n## Optional Simplification Notes (non-blocking)\n- ${simplificationNotes.join('\n- ')}`
    : '';

  const deliveredSession = await coderSession.continue(
    `Run AGENTS.md Base Verification Gate (plus \`npm run sync:ui\` if web/ or dsh/client-bridge.js changed and CONTRIBUTING.md surface checks), commit cleanly on the current branch (do not push or open a PR unless authorized), and return a <=15-line delivery summary.${blockerSection}${simplifySection}`,
    { stage: 'deliver' }
  );

  if (unresolvedBlockers.length) {
    const verbatimBlockers = unresolvedBlockers.map((item) => `- ${item}`).join('\n');
    return {
      ...deliveredSession,
      blocked: true,
      verdict: 'blocked',
      text:
        `## Unresolved Review Blockers (REQUIRES HUMAN/HOST SIGN-OFF — DO NOT AUTO-MERGE)\n` +
        `${verbatimBlockers}\n\n---\n\n${(deliveredSession.text || '').trim()}`,
    };
  }
  return deliveredSession;
};
