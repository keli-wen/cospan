import { agent } from 'cospan/flow';
import scopeInstructions from './scope.md';

export const meta = {
  description: 'Review a diff and suggest simplifications in parallel, read-only.',
  guidance:
    'Provide a PR, issue or local diff to inspect. Both reviewers report findings without editing files.',
  params: {
    simplifier: 'agy/gemini-4-neon',
    reviewer: 'codex/gpt-6.2-sol',
  },
};

export default async ({ prompt: reviewTargetPrompt, params = meta.params }) => {
  const codeReviewer = agent(params.reviewer, {
    effort: 'high',
    readonly: true,
    role: 'reviewer',
    instructions: `Read and follow REVIEW.md.\n\n${scopeInstructions}`,
  });

  const diffSimplifier = agent(params.simplifier, {
    effort: 'high',
    readonly: true,
    role: 'simplifier',
    instructions: `Read and follow SIMPLIFY.md (respecting REVIEW.md §4 scope boundaries).\n\n${scopeInstructions}`,
  });

  const [reviewSession, simplifySession] = await Promise.all([
    codeReviewer.run(reviewTargetPrompt, { stage: 'review' }),
    diffSimplifier.run(reviewTargetPrompt, { stage: 'simplify' }),
  ]);

  return [
    `# Review & Simplify Report\nTarget: ${reviewTargetPrompt.trim()}`,
    `## Code Review (\`${params.reviewer}\` · \`REVIEW.md\` · \`${reviewSession.jobId}\`)\n\n${reviewSession.text.trim()}`,
    `## Simplification Pass (\`${params.simplifier}\` · \`SIMPLIFY.md\` · \`${simplifySession.jobId}\`)\n\n${simplifySession.text.trim()}`,
  ].join('\n\n---\n\n');
};
