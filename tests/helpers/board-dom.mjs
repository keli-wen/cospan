import { BOARD_SCRIPTS } from '../../src/hosts/sidebar/ui-assets.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { ROOT_DIR } from './paths.mjs';

const scripts = BOARD_SCRIPTS.map((file) =>
  fs.readFileSync(path.join(ROOT_DIR, 'web', file), 'utf8')
);

export const settle = () => new Promise((resolve) => setImmediate(resolve));

export function repoInfo(
  root,
  total,
  { pinned = false, running = 0, latest_at = '', counts, temporary = false } = {}
) {
  return {
    workspace_root: root,
    label: path.basename(root),
    total,
    pinned,
    running,
    latest_at,
    temporary,
    ...(counts ? { counts } : {}),
  };
}

export async function withBoardDom(fn) {
  const dom = new JSDOM('<main></main>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  const doc = window.document;
  const container = doc.querySelector('main');
  container.getClientRects = () => [{ width: 320, height: 600 }];
  const observers = [];
  window.IntersectionObserver = class {
    constructor(cb) {
      this.cb = cb;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(isIntersecting) {
      if (!this.disconnected) this.cb([{ isIntersecting }]);
    }
  };
  const timeouts = new Map();
  let id = 0;
  function timer(cb, ms, interval = false) {
    timeouts.set(++id, { cb, ms, interval });
    return id;
  }
  window.setTimeout = (cb, ms) => timer(cb, ms);
  window.setInterval = (cb, ms) => timer(cb, ms, true);
  window.clearTimeout = window.clearInterval = (id) => timeouts.delete(id);
  const setHidden = (hidden) => {
    Object.defineProperty(doc, 'hidden', { value: hidden, configurable: true });
    doc.dispatchEvent(new window.Event('visibilitychange'));
  };
  const copied = [];
  doc.execCommand = (cmd) => {
    if (cmd === 'copy') copied.push(doc.querySelector('textarea').value);
    return cmd === 'copy';
  };
  try {
    window.eval(scripts.join('\n'));
    await fn({
      CospanBoard: window.CospanBoard,
      doc,
      window,
      container,
      timeouts,
      observers,
      setHidden,
      copied,
    });
  } finally {
    window.close();
  }
}

export function history(root, n) {
  return Array.from({ length: n }, (_, i) => ({
    id: path.basename(root) + '-' + i,
    target: 'codex',
    status: 'done',
    workspace_root: root,
    started_at: new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString(),
    prompt_preview: 'Task ' + i,
  }));
}

export function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export function flowJobs() {
  return [
    {
      id: 'flow-run-1',
      workspace_root: '/flow',
      target: 'flow',
      model: 'dev',
      status: 'running',
      started_at: '2026-01-01T00:00:00Z',
      caller_match: true,
      prompt_preview: 'Running flow',
    },
    {
      id: 'codex-step-1',
      workspace_root: '/flow',
      target: 'codex',
      model: 'gpt-6.2-astra',
      status: 'running',
      flow_id: 'flow-run-1',
      parent_job_id: 'flow-run-1',
      flow_stage: 'dev',
      flow_role: 'coder',
      started_at: '2026-01-01T00:00:01Z',
    },
    {
      id: 'solo-done-1',
      workspace_root: '/solo',
      target: 'claude',
      model: 'claude-opus',
      status: 'done',
      started_at: '2026-01-01T00:00:02Z',
      finished_at: '2026-01-01T00:00:09Z',
      elapsed_ms: 7000,
      caller_match: true,
      prompt_preview: 'Finished standalone job',
    },
    {
      id: 'orphan-1',
      workspace_root: '/flow',
      target: 'agy',
      status: 'done',
      flow_id: 'flow-missing-9',
      parent_job_id: 'flow-missing-9',
      flow_stage: 'review',
      flow_role: 'reviewer',
      started_at: '2026-01-01T00:00:00Z',
      finished_at: '2026-01-01T00:00:10Z',
    },
  ];
}

// Small complete boards used by drawer/Flow Page tests. The pagination tests
// supply their own adapter so they can assert each requested root and limit.
export function jobListing(getJobs, pinned = '/ws') {
  const rootOf = (job) => job.workspace_root || pinned;
  const group = (job) => job.flow_id || job.id;
  const groups = (jobs) => new Set(jobs.map(group));
  return {
    fetchRepos: async () => {
      const jobs = getJobs();
      const roots = new Set([pinned, ...jobs.map(rootOf)]);
      return {
        repos: [...roots].map((root) => {
          const local = jobs.filter((j) => rootOf(j) === root);
          return repoInfo(root, groups(local).size, {
            pinned: root === pinned,
            running: local.filter((j) => j.status === 'running').length,
          });
        }),
        session_count: groups(jobs.filter((j) => j.caller_match)).size,
      };
    },
    fetchBoard: async ({ scope, repo }) => {
      const jobs = getJobs();
      const matches = groups(jobs.filter((j) => j.caller_match));
      return {
        jobs: jobs.filter((j) =>
          scope === 'session' ? matches.has(group(j)) : rootOf(j) === repo
        ),
      };
    },
  };
}

export function liveReaderJob() {
  return {
    id: 'agy-run-1',
    target: 'agy',
    status: 'running',
    caller_match: true,
    started_at: '2026-01-01T00:00:00Z',
    prompt_preview: '1. Long prompt line',
    recent_activities: [{ tool: 'read_file', detail: 'a.ts' }],
    touched_files: ['/tmp/a.ts'],
    latest_text: Array.from({ length: 10 }, (_, i) => `- Step ${i + 1} initial output`).join('\n'),
  };
}

export function readerDetail(job) {
  return {
    ok: true,
    prompt: Array.from({ length: 12 }, (_, i) => `${i + 1}. Long prompt line`).join('\n'),
    progress: {
      recent_activities: job.recent_activities,
      touched_files: job.touched_files,
      latest_text: job.latest_text,
    },
    result_text: job.status === 'done' ? job.latest_text + '\n- Done' : null,
  };
}

export async function mountPagedRepos(CospanBoard, container) {
  const pinned = '/work/pinned',
    fresh = '/work/new',
    live = '/outside/live',
    idle = '/outside/idle';
  const repos = [
    repoInfo(pinned, 10, { pinned: true }),
    repoInfo(fresh, 0, { pinned: true }),
    repoInfo(live, 13, { running: 2 }),
    repoInfo('/tmp/archive', 2, { latest_at: '2026-01-01' }),
    repoInfo(idle, 21),
  ];
  const payload = (repo, limit) => {
    const n = repos.find((r) => r.workspace_root === repo).total;
    const jobs = history(repo, n);
    if (repo === live)
      jobs.slice(0, 2).forEach((j) => {
        j.status = 'running';
      });
    const visible = jobs.slice(0, limit + (repo === live ? 2 : 0));
    return { jobs: visible, remaining: n - visible.length };
  };
  const reads = [];
  const delays = new Map();
  const board = CospanBoard.mount(container, {
    fetchRepos: async () => ({ repos, session_count: 0 }),
    fetchBoard: ({ scope, repo, limit }) => {
      reads.push([scope, repo, limit]);
      if (delays.has(repo)) return delays.get(repo).promise;
      return Promise.resolve(payload(repo, limit));
    },
  });
  await settle();
  const section = (path) => container.querySelector(`[data-repo="${path}"]`);
  const toggle = (path) => section(path).querySelector('.cospan-repo-toggle');
  const cards = (path) => section(path).querySelectorAll('.cospan-task-card');
  return { pinned, fresh, live, idle, reads, board, section, toggle, cards, delays, payload };
}

export async function collectActionTexts(root, insert = false, overrides = {}) {
  let output;
  await withBoardDom(async ({ CospanBoard, container, copied }) => {
    const drafts = [];
    const jobs = flowJobs()
      .filter((j) => j.caller_match)
      .map((j) => ({ ...j, workspace_root: root, ...(j.target === 'flow' ? {} : overrides) }));
    const board = CospanBoard.mount(container, {
      getInitialState: () => ({ workspaceLabel: '/home/repo', sessionId: 's' }),
      ...jobListing(() => jobs, '/home/repo'),
      prefillInput: insert ? (text) => drafts.push(text) : undefined,
      fetchDetail: async () => ({ ok: true }),
    });
    await settle();
    container.querySelector('[data-kind="job"] .cospan-task-summary').click();
    await settle();
    container.querySelector('.cospan-continue-btn').click();
    await settle();
    board.openFlow('flow-run-1');
    await settle();
    container.querySelector('.fp-foot .cospan-btn').click();
    await settle();
    output = { drafts, copied };
    board.destroy();
  });
  return output;
}

export async function mountCutoffBoard(CospanBoard, container) {
  const [flow, child] = flowJobs();
  const recent = history('/flow', 8);
  const snapshot = deferred(),
    calls = [];
  let finished = false;
  let terminalRead = false;
  const board = CospanBoard.mount(container, {
    fetchRepos: async () => ({
      repos: [
        repoInfo('/other', 12, { pinned: true }),
        repoInfo('/flow', 12, { running: finished ? 0 : 2 }),
      ],
      session_count: 0,
    }),
    fetchBoard: async (options) => {
      calls.push(options);
      if (options.repo === '/other')
        return { jobs: [{ id: 'other', target: 'flow' }], remaining: 11 };
      if (terminalRead && !options.focusId) return snapshot.promise;
      const family = [flow, child].map((j) => (finished ? { ...j, status: 'done' } : j));
      return { jobs: [...recent, ...family], remaining: 3 };
    },
  });
  await settle();
  return {
    board,
    calls,
    flow,
    startLastPoll() {
      terminalRead = true;
      return board.refresh();
    },
    finishLastPoll() {
      finished = true;
      snapshot.resolve({ jobs: recent, remaining: 4 });
    },
  };
}

export function mountSwitchingBoard(CospanBoard, container) {
  let notify;
  let mode = 'index';
  let firstIndex = true;
  const pending = Object.fromEntries(
    ['index', 'repo', 'session', 'detail'].map((k) => [k, deferred()])
  );
  const old = history('/old', 1)[0],
    next = { ...old, workspace_root: '/new', prompt_preview: 'New job' };
  const board = CospanBoard.mount(container, {
    subscribe(cb) {
      notify = cb;
    },
    fetchRepos: async () => {
      if (firstIndex) {
        firstIndex = false;
        return pending.index.promise;
      }
      if (mode === 'repo')
        return { repos: [repoInfo('/old', 1, { pinned: true })], session_count: 0 };
      return { repos: [repoInfo('/new', 1, { pinned: true })], session_count: 1 };
    },
    fetchBoard: async () => {
      if (mode === 'repo' || mode === 'session') return pending[mode].promise;
      return { jobs: [mode === 'detail' ? old : next] };
    },
    fetchDetail: async () => pending.detail.promise,
  });
  return {
    board,
    pending,
    old,
    async switchContext(stage) {
      mode = stage;
      notify({ sessionId: stage });
      await settle();
    },
  };
}
