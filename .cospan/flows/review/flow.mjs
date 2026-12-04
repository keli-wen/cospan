// Plain read-only review flow (no edits, no refix loop). For end-to-end dev + refix, see ../dev/flow.mjs.
import { agent } from 'cospan/flow';
import scopeInstructions from './scope.md';

const codeReviewer = agent('codex/gpt-6.2-sol', {
  effort: 'high',
  readonly: true,
  role: 'reviewer',
  instructions: `Read and follow REVIEW.md.\n\n${scopeInstructions}`,
});

const diffSimplifier = agent('agy/gemini-4-neon', {
  effort: 'high',
  readonly: true,
  role: 'simplifier',
  instructions: `Read and follow SIMPLIFY.md (respecting REVIEW.md §4 scope boundaries).\n\n${scopeInstructions}`,
});

export default async ({ prompt: reviewTargetPrompt }) => {
  const [reviewSession, simplifySession] = await Promise.all([
    codeReviewer.run(reviewTargetPrompt, { stage: 'review' }),
    diffSimplifier.run(reviewTargetPrompt, { stage: 'simplify' }),
  ]);

  return [
    `# Review & Simplify Report\nTarget: ${reviewTargetPrompt.trim()}`,
    `## Code Review (\`codex/gpt-6.2-sol\` · \`REVIEW.md\` · \`${reviewSession.jobId}\`)\n\n${reviewSession.text.trim()}`,
    `## Simplification Pass (\`agy/gemini-4-neon\` · \`SIMPLIFY.md\` · \`${simplifySession.jobId}\`)\n\n${simplifySession.text.trim()}`,
  ].join('\n\n---\n\n');
};
