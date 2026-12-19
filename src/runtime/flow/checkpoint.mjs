import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicJSON, readTextRetry } from '../jobs/state-lock.mjs';
import { loadState, repoRoot, workspaceStateDir } from '../jobs/store.mjs';
import { stripDeliverableFooter } from '../jobs/envelope.mjs';
import { extractStructuredJson, validateJsonSchema } from './schema.mjs';

// Nested turns belong to the enclosing refine invocation, even after an override.
export const REFINE_TURN = Symbol('refineTurn');

function checkpointPath(root, id) {
  return path.join(workspaceStateDir(root), 'jobs', `${id}.checkpoint.json`);
}

function sourceHash(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readCheckpoint(file, id) {
  if (!fs.existsSync(file)) throw new Error(`No checkpoint for flow "${id}". Start a new flow.`);
  const data = JSON.parse(readTextRetry(file));
  if (data.version !== 1 || data.flowId !== id || !Array.isArray(data.steps)) {
    throw new Error(`Invalid checkpoint for flow "${id}".`);
  }
  return data;
}

function resumeIndex(steps, status, from, requestExtension) {
  if (from) {
    const index = steps.findIndex((s) => s.stage === from);
    if (index < 0) throw new Error(`Unknown --from stage "${from}" in this checkpoint.`);
    const gap = steps.slice(0, index).find((s) => !s.done);
    if (gap) throw new Error(`Cannot replay unfinished stage "${gap.stage}" before --from.`);
    return index;
  }
  const failed = steps.findIndex((s) => !s.done);
  const halted = steps.findLastIndex((s) => s.kind === 'refine' && s.done && s.verdict !== 'pass');
  // An explicit extension can reopen a review even after a delivery report.
  if (requestExtension && halted >= 0 && steps[failed]?.kind !== 'refine') return halted;
  if (failed >= 0 && status !== 'done') return failed;
  // A script can throw between primitive calls, including just after a completed review.
  if (status !== 'done' && status !== 'attention') return steps.length;
  if (halted >= 0 && (status === 'attention' || halted === steps.length - 1)) return halted;
  if (status === 'attention') return steps.length;
  throw new Error('No halted step to continue. Use --from <stage> to rerun a stage.');
}

export function planResume(spec, status, { from, prompt, extraRounds }) {
  const { steps, sourceHash: previous } = readCheckpoint(
    checkpointPath(spec.root, spec.id),
    spec.id
  );
  const hash = sourceHash(spec.flow_file);
  if (hash !== previous && !from) {
    throw new Error(
      'Flow source hash changed. Specify --from <stage> to choose a replay boundary.'
    );
  }
  // After an error the prompt guides the retry. After delivery it adjudicates the review.
  const requestExtension = extraRounds > 0 || (status === 'done' && Boolean(prompt));
  const index = resumeIndex(steps, status, from, requestExtension);
  const target = steps[index];
  const isRefinement = target?.kind === 'refine';
  if (extraRounds && !isRefinement) {
    throw new Error('--extra-rounds requires a refine stage.');
  }
  const extend = !from && isRefinement && target.done;
  // A failed confirmation may still need the host decision from the preceding fix.
  if (!from && !extend && spec.resume?.index === index) prompt ??= spec.resume.prompt;
  if (extend && target.verdict === 'revise' && !extraRounds && !prompt) {
    throw new Error('Refinement exhausted. Grant --extra-rounds <n> or supply --prompt.');
  }
  return { index, stage: target?.stage, from, prompt, extraRounds, extend, sourceHash: hash };
}

function assertMatches(saved, identity) {
  if (Object.keys(identity).some((k) => saved[k] !== identity[k])) {
    throw new Error(
      `Replay mismatch at "${identity.stage}" (expected "${saved.stage}"). ` +
        'Use --from <stage> at or before the first change.'
    );
  }
}

// Reserve in invocation order, not completion order (Promise.all, synthesize).
// Each save atomically publishes the whole cursor, including any unfinished siblings.
export function createCheckpoint(spec) {
  const file = checkpointPath(spec.root, spec.id);
  const hash = sourceHash(spec.flow_file);
  const resume = spec.resume;
  if (resume && hash !== resume.sourceHash) {
    throw new Error('Flow source hash changed during launch. Retry with --from <stage>.');
  }
  const data = resume
    ? readCheckpoint(file, spec.id)
    : { version: 1, flowId: spec.id, sourceHash: hash, steps: [] };
  const { steps } = data;
  const counts = new Map();
  let cursor = 0;
  const save = () => atomicJSON(file, data);
  if (!resume) save();

  function enter(identity) {
    const { stage } = identity;
    const ordinal = (counts.get(stage) || 0) + 1;
    counts.set(stage, ordinal);
    const index = cursor++;
    const boundary = resume?.index === index;
    if (boundary && resume.from) {
      // --from names the first discarded checkpoint. Only the reused prefix must match.
      steps.length = index;
      data.sourceHash = hash;
    }
    const saved = steps[index];
    if (saved) assertMatches(saved, { ...identity, ordinal });
    const step = saved || { ...identity, ordinal, index, done: false };
    steps[index] = step;
    if (boundary && resume.extend) {
      steps.length = index + 1;
      step.done = false;
      step.overrideThrough = step.rounds;
    }
    if (!step.done) save();
    return { step, resume: boundary ? resume : null };
  }

  return {
    enter,
    save,
    finish() {
      if (cursor < steps.length) {
        throw new Error(`Replay stopped before checkpoint stage "${steps[cursor].stage}".`);
      }
    },
  };
}

export function beginRefinement(ctx, stage, session, evaluator, maxRounds) {
  if (!ctx.checkpoint) return { maxRounds };
  const { step, resume } = ctx.checkpoint.enter({
    stage,
    kind: 'refine',
    inputJobId: session.jobId,
    evaluator: evaluator.target || 'js',
  });
  step.turns ||= {};
  let limit = step.maxRounds ?? maxRounds;
  if (resume?.extend) limit = Math.max(limit + resume.extraRounds, step.rounds + 1);
  else if (resume) limit += resume.extraRounds;
  step.maxRounds = limit;
  if (!step.done) ctx.checkpoint.save();
  return { step, maxRounds: limit, guidance: resume?.prompt };
}

export function refineTurn(step, name) {
  if (!step) return undefined;
  return (step.turns[name] ??= { index: step.index });
}

function sessionFields(session) {
  const { jobId, sessionId, cwd, baseHead, touchedFiles } = session;
  return { jobId, sessionId, cwd, baseHead, touchedFiles };
}

export function finishRefinement(ctx, step, result) {
  if (step && !step.done && !ctx.closed) {
    Object.assign(step, sessionFields(result), {
      done: true,
      rounds: result.rounds,
      verdict: result.verdict,
      evalJobId: result.evaluations.at(-1).jobId || null,
    });
    ctx.checkpoint.save();
  }
  return result;
}

export function saveTurn(ctx, step, session, turnBaseline, turnFiles) {
  if (!step || ctx.closed) return;
  const status = session.baseBaseline?.statusMap;
  Object.assign(step, sessionFields(session), {
    done: true,
    baseline: status && session.baseBaseline === turnBaseline ? [...status] : null,
    turnHead: turnBaseline.head,
    turnFiles: turnFiles === session.touchedFiles ? undefined : turnFiles,
  });
  ctx.checkpoint.save();
}

// Use the existing job result, never a second copy of a transcript or a stale roster path.
// The live Session factory reattaches the current preset, sticky env and lazy git accessors.
export function hydrateSession(step, args, buildSession) {
  const { ctx, resolved, preset } = args;
  const root = repoRoot(step.cwd);
  const job = loadState(root).jobs.find((j) => j.id === step.jobId);
  if (
    !job ||
    job.flow_id !== ctx.flowId ||
    job.target !== preset.target ||
    step.cwd !== resolved.cwd ||
    job.conversation_id !== step.sessionId
  ) {
    throw new Error(`Missing or incompatible checkpoint job "${step.jobId}". Use --from <stage>.`);
  }
  const rawText = readTextRetry(job.result_file);
  const cleanText = stripDeliverableFooter(rawText);
  let data = null;
  if (resolved.schema !== null) {
    const parsed = extractStructuredJson(cleanText);
    if (!parsed.ok || !validateJsonSchema(parsed.value, resolved.schema).ok) {
      throw new Error(
        `Checkpoint job "${job.id}" no longer matches the schema. Use --from <stage>.`
      );
    }
    data = parsed.value;
  }
  return buildSession({
    ...args,
    finalExec: { job, rawText, cleanText },
    data,
    originBaseline: resolved.priorTurn?.baseBaseline || {
      root,
      head: step.baseHead,
      statusMap: step.baseline ? new Map(step.baseline) : null,
    },
    turnBaseline: { head: step.turnHead },
    touchedFiles: step.touchedFiles,
    turnFiles: step.turnFiles ?? step.touchedFiles,
  });
}
