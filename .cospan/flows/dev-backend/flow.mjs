import { agent, refine } from 'cospan/flow';

const SCOPE_SCHEMA = {
  type: 'object',
  required: ['action', 'reason'],
  properties: {
    action: { type: 'string', enum: ['skip', 'tighten'] },
    reason: { type: 'string' },
    scopedConstraints: { type: 'string' },
  },
};

export const meta = {
  description: 'Check scope, implement and review changes to the CLI, runtime or hosts.',
  guidance:
    'Use for core changes that need a scope check before coding. The coder also handles fixes and delivery.',
  params: {
    scope: 'agy/gemini-4-neon',
    coder: {
      description: 'Overrides the coder environment settings (fallback codex/gpt-6.2-sol).',
    },
    simplifier: 'agy/gemini-4-neon',
    reviewer: 'codex/gpt-6.2-sol',
  },
};

// Older hosts omit params. Keep the coder environment fallback on those hosts.
export default async ({ prompt: issuePrompt, params = { ...meta.params, coder: undefined } }) => {
  const scopeTightener = agent(params.scope, {
    effort: 'high',
    readonly: true,
    role: 'architect',
    timeout: '5m',
    schema: SCOPE_SCHEMA,
    instructions:
      'Follow AGENTS.md and CONTRIBUTING.md. ' +
      'In <=5 fast reads, return action="skip" if file boundaries and invariants are already explicit; ' +
      'otherwise return action="tighten" with <=20 concise bullet lines in scopedConstraints locking touched files, contract invariants, anti-bloat limits, and non-goals.',
  });
  const coderAgent = agent(
    params.coder ||
      process.env.COSPAN_DEV_BACKEND_CODER ||
      process.env.COSPAN_DEV_CODER ||
      'codex/gpt-6.2-sol',
    {
      effort: process.env.COSPAN_DEV_BACKEND_EFFORT || process.env.COSPAN_DEV_EFFORT || 'high',
      role: 'coder',
      instructions:
        'Follow AGENTS.md, CONTRIBUTING.md, tests/README.md, and SIMPLIFY.md. ' +
        'Run targeted offline checks for touched surfaces and leave a concise summary.',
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

  const scopeTurn = await scopeTightener.run(issuePrompt, { stage: 'scope' });
  const scopedConstraints = scopeTurn.data?.scopedConstraints?.trim();
  const devPrompt =
    scopeTurn.data?.action === 'tighten' && scopedConstraints
      ? `${issuePrompt}\n\n## Scope Guardrails (Pre-Locked)\n${scopedConstraints}`
      : issuePrompt;

  let coderSession = await coderAgent.run(devPrompt, { stage: 'dev' });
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
    `Run AGENTS.md Base Verification Gate (plus CONTRIBUTING.md surface checks), commit cleanly on the current branch (do not push or open a PR unless authorized), and return a <=15-line delivery summary.${blockerSection}${simplifySection}`,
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
