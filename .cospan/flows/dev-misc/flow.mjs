import { agent, refine } from 'cospan/flow';

export const meta = {
  description: 'Implement, simplify and review UI, documentation or mixed changes.',
  guidance: 'Use dev-backend for runtime or CLI work. The coder also handles fixes and delivery.',
  params: {
    coder: {
      description: 'Overrides the coder environment settings (fallback agy/gemini-4-neon).',
    },
    simplifier: 'agy/gemini-4-neon',
    reviewer: 'codex/gpt-6.2-sol',
  },
};

// Older hosts omit params. Keep the coder environment fallback on those hosts.
export default async ({ prompt: issuePrompt, params = { ...meta.params, coder: undefined } }) => {
  const coderAgent = agent(
    params.coder ||
      process.env.COSPAN_DEV_MISC_CODER ||
      process.env.COSPAN_DEV_CODER ||
      'agy/gemini-4-neon',
    {
      effort: process.env.COSPAN_DEV_MISC_EFFORT || process.env.COSPAN_DEV_EFFORT || 'high',
      role: 'coder',
      instructions:
        'Follow AGENTS.md, CONTRIBUTING.md, tests/README.md, and SIMPLIFY.md. ' +
        'Run targeted offline checks (and `npm run sync:bundles` whenever web/ or dsh/client-bridge.js changes) and leave a concise summary.',
    }
  );
  const diffSimplifier = agent(params.simplifier, {
    effort: 'high',
    readonly: true,
    role: 'simplifier',
  });
  const codeReviewer = agent(params.reviewer, {
    effort: 'high',
    readonly: true,
    role: 'reviewer',
  });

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
    `Run AGENTS.md Base Verification Gate (plus \`npm run sync:bundles\` if web/ or dsh/client-bridge.js changed and CONTRIBUTING.md surface checks), commit cleanly on the current branch (do not push or open a PR unless authorized), and return a <=15-line delivery summary.${blockerSection}${simplifySection}`,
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
