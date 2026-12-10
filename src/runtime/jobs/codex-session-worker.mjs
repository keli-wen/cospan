import { loadEffectiveConfig } from '../targets/config.mjs';
import {
  effectiveCodexHomePaths,
  pinCodexHomeEnv,
  resolveCodexHome,
  verifyCodexHome,
  verifyCodexStorage,
} from '../targets/codex-home.mjs';
import { promoteCodexClaim, releaseCodexClaim } from './codex-session-claims.mjs';
import { admitCodexSession, makeResumeAlias, UUID } from './codex-session-ledger.mjs';
import { scheduleCodexGc } from './codex-session-gc.mjs';

function warn(error) {
  process.stderr.write(`cospan warning: ${error.message || error}\n`);
}

function prepareFreshCodexHome(env, cwd) {
  try {
    return resolveCodexHome(env, cwd);
  } catch (error) {
    // Codex can create a missing home on its first use. Validate it after thread.started.
    const { home, sqlite } = effectiveCodexHomePaths(env, cwd);
    if (error.code === 'ENOENT' && (!sqlite || sqlite === home)) return undefined;
    warn(`Codex session retention skipped: ${error.message}`);
    return null;
  }
}

export function prepareWorkerCodexSession({ spec, job, root, env, cwd }) {
  let key = spec.codex_session_key;
  let trackingDisabled = false;
  let home;
  if (spec.codex_home) {
    home = verifyCodexHome(spec.codex_home);
    if (key) {
      const { aliasStored } = promoteCodexClaim(key, makeResumeAlias(job, root));
      if (!aliasStored) warn('Codex session ledger is at capacity; new resume alias was omitted');
    }
  } else if (!spec.conversation_id) {
    const { retention } = loadEffectiveConfig({ globalOnly: true });
    trackingDisabled = !retention.trusted.enabled;
    if (!trackingDisabled) home = prepareFreshCodexHome(env, cwd);
  }

  return {
    env: home ? pinCodexHomeEnv(env, home) : env,
    rememberNativeStart(threadId) {
      if (trackingDisabled || home === null || spec.conversation_id || !UUID.test(threadId)) {
        return key;
      }
      trackingDisabled = true;
      try {
        const verified = home ? verifyCodexStorage(home) : resolveCodexHome(env, cwd);
        if (!loadEffectiveConfig({ globalOnly: true }).retention.trusted.enabled) return key;
        key = admitCodexSession(verified, threadId, makeResumeAlias(job, root));
        if (!key) warn('Codex session already recorded or ledger full; fresh run is unmanaged');
      } catch (error) {
        warn(error);
      }
      return key;
    },
    get key() {
      return key;
    },
  };
}

export function finishWorkerCodexSession(key, jobId) {
  try {
    releaseCodexClaim(key, jobId);
    scheduleCodexGc();
  } catch (error) {
    warn(error);
  }
}
