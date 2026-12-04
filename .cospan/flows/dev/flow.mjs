// End-to-end repo dev flow with optional scope tightening, parallel review + simplify,
// and a refix loop that protects unresolved review blockers from silent non-blocking downgrades.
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

const VERDICT_SCHEMA = {
  type: 'object',
  required: ['verdict', 'summary'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'revise', 'blocked'] },
    summary: { type: 'string' },
    feedback: { type: 'string' },
  },
};

const CODER_SPEC = process.env.COSPAN_DEV_CODER || 'codex/gpt-6.2-astra';
const SKIP_SCOPE = process.env.COSPAN_DEV_SKIP_SCOPE === '1';
const REVIEW_MAX_ROUNDS = 2;
const SIMPLIFY_MAX_ROUNDS = 1;

const scopeTightener = agent('agy/gemini-4-neon', {
  effort: 'high',
  readonly: true,
  role: 'architect',
  timeout: '5m',
  schema: SCOPE_SCHEMA,
  instructions:
    'Read AGENTS.md (max 3-5 fast reads; do not read full files or run tests). ' +
    'Return action="skip" if module boundaries and non-goals are already clear, or ' +
    'action="tighten" with <=15 bullet scopedConstraints locking module ownership, ' +
    'contract guardrails, and non-goals.',
});

const coderAgent = agent(CODER_SPEC, {
  effort: 'xhigh',
  role: 'coder',
  timeout: '60m',
  instructions:
    'Read and follow AGENTS.md, CONTRIBUTING.md, tests/README.md, and SIMPLIFY.md. ' +
    'Implement the requested scope cleanly, run targeted offline checks for touched surfaces, ' +
    'and leave a concise summary.',
});

const codeReviewer = agent('codex/gpt-6.2-sol', {
  effort: 'high',
  readonly: true,
  role: 'reviewer',
  timeout: '30m',
  schema: VERDICT_SCHEMA,
  instructions:
    'Read and follow AGENTS.md, REVIEW.md, and CONTRIBUTING.md. ' +
    'Inspect changes via git diff <baseHead>. Return verdict="pass" when Blocker === 0, ' +
    '"revise" with file:line fixes for reproducible Blockers/contract drift, or "blocked" ' +
    'only for unrecoverable P0 hazards. On round > 0, check prior findings and regressions only.',
});

const diffSimplifier = agent('agy/gemini-4-neon', {
  effort: 'medium',
  readonly: true,
  role: 'simplifier',
  timeout: '20m',
  schema: VERDICT_SCHEMA,
  instructions:
    'Read and follow SIMPLIFY.md (respecting AGENTS.md and REVIEW.md §4). ' +
    'Audit newly written code via git diff <baseHead>. Return verdict="pass" if already lean, ' +
    'or "revise" with concrete file:line cuts (never "blocked"). On round > 0, verify prior cuts only.',
});

const DELIVER_PROMPT =
  'Run AGENTS.md Base Verification Gate (plus CONTRIBUTING.md surface checks), commit cleanly ' +
  'on the current branch without pushing or opening a PR unless explicitly authorized, and ' +
  'return a <=15-line delivery summary (flag any Unresolved Review Blockers below at the top ' +
  'as NEEDS_HUMAN_REVIEW — DO NOT AUTO-MERGE).';

function buildL0ManifestPrompt(session, round) {
  const baseHead = session.baseHead || 'HEAD';
  const touchedCount = session.touchedFiles?.length ?? 0;
  const sampleFiles = (session.touchedFiles || []).slice(0, 40).join('\n- ');
  const overflowNote = touchedCount > 40 ? `\n... (+${touchedCount - 40} more files)` : '';
  const heading =
    round === 0
      ? '[Initial Evaluation — review + simplify pass]'
      : `[Scope-Frozen Confirmation Check ${round}/${REVIEW_MAX_ROUNDS} — verify prior findings only]`;

  return [
    heading,
    `- Workspace: ${session.cwd}`,
    `- Base Commit: ${baseHead}`,
    `- Touched Files (${touchedCount}):${sampleFiles ? `\n- ${sampleFiles}${overflowNote}` : ' (check git status)'}`,
    `- Inspect diffs on demand: \`git status --short\` and \`git diff ${baseHead} -- <file>\``,
    `\n## Author Summary\n${(session.text || '(empty)').slice(0, 4000)}`,
  ].join('\n');
}

function runOrContinueCheck({ previousTurn, preset, evalPrompt, cwd, stage, label }) {
  const call = previousTurn
    ? previousTurn.continue(evalPrompt, {
        cwd,
        readonly: true,
        schema: VERDICT_SCHEMA,
        stage,
      })
    : preset.run(evalPrompt, { cwd, stage });
  return call.then((turn) => ({ label, turn, ...turn.data }));
}

export default async ({ prompt: issuePrompt }) => {
  // 1. Optional fast read-only scope check (skip via COSPAN_DEV_SKIP_SCOPE=1 for pre-locked specs)
  let tightened = '';
  if (!SKIP_SCOPE) {
    const scopeTurn = await scopeTightener.run(issuePrompt, { stage: 'scope' });
    if (scopeTurn.data?.action === 'tighten' && scopeTurn.data?.scopedConstraints?.trim()) {
      tightened = `\n\n## Architectural & Scope Guardrails (Pre-Locked)\n${scopeTurn.data.scopedConstraints.trim()}`;
    }
  }

  // 2. Scoped implementation + targeted local checks
  let coderSession = await coderAgent.run(`${issuePrompt}${tightened}`, { stage: 'dev' });

  let reviewTurn = null;
  let simplifyTurn = null;
  const simplificationNotes = [];

  // 3. Parallel Review (REVIEW.md, up to 2 fix rounds) + Simplify (SIMPLIFY.md, capped at 1 round)
  coderSession = await refine(coderSession, {
    stage: 'review-simplify',
    maxRounds: REVIEW_MAX_ROUNDS,
    evaluator: async (currentSession, { round }) => {
      const evalPrompt = buildL0ManifestPrompt(currentSession, round);
      const pendingChecks = [];

      const shouldReview = round === 0 || reviewTurn?.data?.verdict === 'revise';
      const shouldSimplify =
        round <= SIMPLIFY_MAX_ROUNDS && (round === 0 || simplifyTurn?.data?.verdict === 'revise');

      if (shouldReview) {
        pendingChecks.push(
          runOrContinueCheck({
            previousTurn: reviewTurn,
            preset: codeReviewer,
            evalPrompt,
            cwd: currentSession.cwd,
            stage: `review:r${round}`,
            label: 'Review (REVIEW.md)',
          }).then((result) => {
            reviewTurn = result.turn;
            return { kind: 'review', ...result };
          })
        );
      }

      if (shouldSimplify) {
        pendingChecks.push(
          runOrContinueCheck({
            previousTurn: simplifyTurn,
            preset: diffSimplifier,
            evalPrompt,
            cwd: currentSession.cwd,
            stage: `simplify:r${round}`,
            label: 'Simplify (SIMPLIFY.md)',
          }).then((result) => {
            simplifyTurn = result.turn;
            return { kind: 'simplify', ...result };
          })
        );
      }

      const results = await Promise.all(pendingChecks);
      const blockedItem = results.find((item) => item.verdict === 'blocked');
      if (blockedItem) {
        return {
          verdict: 'blocked',
          summary: `[${blockedItem.label}] ${blockedItem.summary}`,
          feedback: blockedItem.feedback || blockedItem.summary,
        };
      }

      const actionableRevises = [];
      for (const item of results) {
        if (item.verdict !== 'revise') continue;
        // Cap simplify rework at SIMPLIFY_MAX_ROUNDS so optional polish never triggers Round 2.
        if (item.kind === 'simplify' && round >= SIMPLIFY_MAX_ROUNDS) {
          simplificationNotes.push(item.feedback || item.summary);
          continue;
        }
        actionableRevises.push(item);
      }

      if (actionableRevises.length > 0) {
        return {
          verdict: 'revise',
          summary: actionableRevises.map((item) => `${item.label}: ${item.summary}`).join(' | '),
          feedback: actionableRevises
            .map((item) => `### ${item.label}\n${item.feedback || item.summary}`)
            .join('\n\n'),
        };
      }

      return {
        verdict: 'pass',
        summary: results.map((item) => `${item.label}: ${item.summary}`).join(' | '),
      };
    },
  });

  if (coderSession.blocked) return coderSession;

  const blockerSection = !coderSession.passed
    ? `\n\n## Unresolved Review Blockers (REQUIRES HUMAN/HOST SIGN-OFF — DO NOT AUTO-MERGE)\n${coderSession.feedback || coderSession.summary}`
    : '';
  const simplifySection = simplificationNotes.length
    ? `\n\n## Optional Simplification Notes (non-blocking)\n- ${simplificationNotes.join('\n- ')}`
    : '';

  // 4. Final repo verification gates & clean local commit
  return await coderSession.continue(`${DELIVER_PROMPT}${blockerSection}${simplifySection}`, {
    stage: 'deliver',
  });
};
