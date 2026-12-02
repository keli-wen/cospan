import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../helpers/paths.mjs';

function matchesSimpleSelector(node, sel) {
  if (!node || typeof node !== 'object') return false;
  const attrRe = /\[data-([a-z-]+)(?:=['"]([^'"]+)['"])?\]/gu;
  for (const m of sel.matchAll(attrRe)) {
    const key = m[1].replace(/-([a-z])/gu, (_, c) => c.toUpperCase());
    if (m[2] === undefined) {
      if (!(key in (node.dataset || {}))) return false;
    } else if (node.dataset?.[key] !== m[2]) {
      return false;
    }
  }
  const classMatches = sel.replace(attrRe, '').match(/\.[a-z0-9_-]+/giu) || [];
  const classes = String(node.className || '').split(/\s+/u);
  return classMatches.every((cls) => classes.includes(cls.slice(1)));
}

function collectMatches(root, sel, out = []) {
  for (const child of root.children || []) {
    if (matchesSimpleSelector(child, sel)) out.push(child);
    collectMatches(child, sel, out);
  }
  return out;
}

function resetDescendantScroll(node) {
  if (!node || typeof node !== 'object') return;
  if ('scrollTop' in node) node.scrollTop = 0;
  for (const child of node.children || []) resetDescendantScroll(child);
}

function createFakeNode(tag) {
  const listeners = new Map();
  let textVal = '';
  const node = {
    tagName: tag,
    className: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    scrollTop: 0,
    textWrites: 0,
    rects: [{ width: 320, height: 600 }],
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    get textContent() {
      return textVal;
    },
    set textContent(v) {
      textVal = String(v ?? '');
      node.textWrites += 1;
      node.scrollTop = 0;
      node.children = [];
    },
    get firstElementChild() {
      return node.children[0] || null;
    },
    get nextElementSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx >= 0 ? node.parentNode.children[idx + 1] || null : null;
    },
    getClientRects() {
      return node.rects;
    },
    setAttribute() {},
    select() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    click() {
      const ev = { stopPropagation() {} };
      for (const fn of listeners.get('click') || []) fn(ev);
    },
    appendChild(child) {
      if (!child) return child;
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    append(...items) {
      for (const it of items) node.appendChild(it);
    },
    replaceChildren(...items) {
      node.scrollTop = 0;
      node.children = [];
      for (const it of items) node.appendChild(it);
    },
    insertBefore(child, ref) {
      const wasConnected = child.parentNode !== null;
      const oldIdx = node.children.indexOf(child);
      if (oldIdx !== -1) node.children.splice(oldIdx, 1);
      if (wasConnected) resetDescendantScroll(child);
      const idx = node.children.indexOf(ref);
      child.parentNode = node;
      if (idx === -1) node.children.push(child);
      else node.children.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = node.children.indexOf(child);
      if (idx !== -1) node.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    },
    replaceWith(next) {
      if (!node.parentNode) return;
      const idx = node.parentNode.children.indexOf(node);
      if (idx !== -1) {
        next.parentNode = node.parentNode;
        node.parentNode.children[idx] = next;
      }
    },
    remove() {
      if (!node.parentNode) return;
      const idx = node.parentNode.children.indexOf(node);
      if (idx !== -1) node.parentNode.children.splice(idx, 1);
      node.parentNode = null;
    },
    querySelector(sel) {
      return collectMatches(node, sel)[0] || null;
    },
    querySelectorAll(sel) {
      return collectMatches(node, sel);
    },
    classList: { add() {} },
    set innerHTML(_v) {
      node.firstChild = createFakeNode('svg');
    },
    firstChild: null,
  };
  return node;
}

function createFakeDom() {
  const docListeners = new Map();
  const body = createFakeNode('body');
  const copied = [];
  const doc = {
    hidden: false,
    body,
    copied,
    createElement: createFakeNode,
    createTextNode: (t) => ({ textContent: String(t) }),
    execCommand(cmd) {
      if (cmd === 'copy' && body.children.length > 0) {
        copied.push(body.children[body.children.length - 1].value);
        return true;
      }
      return false;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of docListeners.get(type) || []) fn();
    },
    listenerCount(type) {
      return docListeners.get(type)?.size || 0;
    },
  };
  return { doc, container: createFakeNode('div') };
}

async function withFakeBoardEnv(fn) {
  const { doc, container } = createFakeDom();
  const timeouts = new Map();
  const observers = [];
  let nextTimerId = 1;
  const saved = {
    document: globalThis.document,
    IntersectionObserver: globalThis.IntersectionObserver,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    CospanBoard: globalThis.CospanBoard,
  };
  globalThis.document = doc;
  globalThis.IntersectionObserver = class FakeIntersectionObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      this.observed = [];
      observers.push(this);
    }
    observe(target) {
      this.observed.push(target);
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(isIntersecting) {
      if (!this.disconnected) this.cb([{ isIntersecting }]);
    }
  };
  globalThis.setTimeout = (cb, ms) => {
    const id = nextTimerId++;
    timeouts.set(id, { cb, ms });
    return id;
  };
  globalThis.clearTimeout = (id) => timeouts.delete(id);
  globalThis.setInterval = (cb, ms) => {
    const id = nextTimerId++;
    timeouts.set(id, { cb, ms, interval: true });
    return id;
  };
  globalThis.clearInterval = (id) => timeouts.delete(id);

  const boardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'ui', 'cospan-board.js'), 'utf8');
  new Function(boardSrc)();
  try {
    await fn({ CospanBoard: globalThis.CospanBoard, doc, container, timeouts, observers });
  } finally {
    Object.assign(globalThis, saved);
  }
}

test('CospanBoard pauses when hidden/collapsed and resumes via visibility & observer', async () => {
  await withFakeBoardEnv(async ({ CospanBoard, doc, container, timeouts, observers }) => {
    let notify;
    const pending = [];
    let fetchCount = 0;
    const board = CospanBoard.mount(container, {
      host: 'dsh',
      getInitialState: () => ({ workspaceLabel: '', sessionId: 's1' }),
      subscribe: (cb) => {
        notify = cb;
        return () => {};
      },
      fetchBoard: () => {
        fetchCount += 1;
        return new Promise((resolve) => pending.push(resolve));
      },
    });
    assert.equal(fetchCount, 1);
    assert.equal(observers.length, 1);

    // Hide document while fetch #1 is in flight and switch session: must NOT stall inFlight
    doc.hidden = true;
    doc.emit('visibilitychange');
    notify({ sessionId: 's2' });
    pending.shift()({ workspace: '/w1', caller_session_id: 's1', jobs: [] });
    await new Promise((r) => process.nextTick(r));
    assert.equal(timeouts.size, 0);
    assert.equal(fetchCount, 1);

    // Showing document resumes immediately with fetch #2 and schedules 8s idle poll
    doc.hidden = false;
    doc.emit('visibilitychange');
    assert.equal(fetchCount, 2);
    pending.shift()({ workspace: '/w2', caller_session_id: 's2', jobs: [] });
    await new Promise((r) => process.nextTick(r));
    assert.equal([...timeouts.values()].find((t) => !t.interval)?.ms, 8000);

    // Collapsing sidebar (empty rects + observer not intersecting) pauses polling
    container.rects = [];
    observers[0].trigger(false);
    assert.equal(timeouts.size, 0);

    // Expanding sidebar resumes immediately via IntersectionObserver and uses 2s running poll
    container.rects = [{ width: 320, height: 600 }];
    observers[0].trigger(true);
    assert.equal(fetchCount, 3);
    pending.shift()({
      workspace: '/w2',
      caller_session_id: 's2',
      jobs: [{ id: 'j1', target: 'codex', status: 'running', started_at: '2026-01-01T00:00:00Z' }],
    });
    await new Promise((r) => process.nextTick(r));
    assert.equal([...timeouts.values()].find((t) => !t.interval)?.ms, 2000);

    // Disconnecting container also prevents polling
    container.isConnected = false;
    observers[0].trigger(false);
    assert.equal(timeouts.size, 0);

    board.destroy();
    assert.equal(timeouts.size, 0);
    assert.equal(observers[0].disconnected, true);
    assert.equal(doc.listenerCount('visibilitychange'), 0);
  });
});

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => process.nextTick(r));
  }
}

test('CospanBoard keeps detail DOM and scrollTop across running polls and updates', async () => {
  await withFakeBoardEnv(async ({ CospanBoard, doc, container }) => {
    const longPrompt = Array.from({ length: 12 }, (_, i) => `${i + 1}. Long prompt line`).join(
      '\n'
    );
    const longReply1 = Array.from({ length: 10 }, (_, i) => `- Step ${i + 1} initial output`).join(
      '\n'
    );
    const longReply2 = `${longReply1}\n- Step 11 streamed output`;

    let liveJob = {
      id: 'agy-run-1',
      target: 'agy',
      status: 'running',
      started_at: '2026-01-01T00:00:00Z',
      caller_match: true,
      prompt_preview: '1. Long prompt line',
      recent_activities: [{ tool: 'read_file', detail: 'a.ts' }],
      touched_files: ['/tmp/a.ts'],
      latest_text: longReply1,
    };
    let liveDetail = {
      ok: true,
      prompt: longPrompt,
      progress: {
        recent_activities: liveJob.recent_activities,
        touched_files: liveJob.touched_files,
        latest_text: longReply1,
      },
    };

    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      fetchBoard: async () => ({
        workspace: '/ws',
        caller_session_id: 's1',
        jobs: [liveJob],
      }),
      fetchDetail: async () => liveDetail,
    });
    await flushMicrotasks();

    // Expand job card, then expand both query and reply viewports and scroll them down
    container.querySelector('.cospan-task-summary').click();
    await flushMicrotasks();
    const detailWrap = container.querySelector('.cospan-task-detail');
    const queryVp = container.querySelector('.cospan-qa-viewport[data-kind="query"]');
    const replyVp = container.querySelector('.cospan-qa-viewport[data-kind="reply"]');
    const expandBars = container.querySelectorAll('.cospan-expand-bar');
    expandBars[0].click();
    expandBars[1].click();

    assert.equal(queryVp.dataset.state, 'expanded');
    assert.equal(replyVp.dataset.state, 'expanded');
    queryVp.scrollTop = 180;
    replyVp.scrollTop = 95;
    const queryWritesBefore = queryVp.textWrites;

    // Poll #1: identical payload must not oscillate detailLoading or rewrite viewports
    await board.refresh();
    await flushMicrotasks();
    assert.equal(container.querySelector('.cospan-task-detail'), detailWrap);
    assert.equal(container.querySelector('.cospan-qa-viewport[data-kind="query"]'), queryVp);
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);
    assert.equal(queryVp.textWrites, queryWritesBefore);

    // Poll #2: new tool activity + touched file + streamed reply text keep DOM & scrollTop
    liveJob = {
      ...liveJob,
      recent_activities: [
        { tool: 'read_file', detail: 'a.ts' },
        { tool: 'edit_file', detail: 'b.ts' },
      ],
      touched_files: ['/tmp/a.ts', '/tmp/b.ts'],
      latest_text: longReply2,
    };
    liveDetail = {
      ...liveDetail,
      progress: {
        recent_activities: liveJob.recent_activities,
        touched_files: liveJob.touched_files,
        latest_text: longReply2,
      },
    };
    await board.refresh();
    await flushMicrotasks();
    assert.equal(container.querySelector('.cospan-task-detail'), detailWrap);
    assert.equal(container.querySelector('.cospan-qa-viewport[data-kind="query"]'), queryVp);
    assert.equal(container.querySelector('.cospan-qa-viewport[data-kind="reply"]'), replyVp);
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);
    assert.equal(queryVp.textWrites, queryWritesBefore);
    assert.equal(container.querySelectorAll('.cospan-file-pill').length, 2);

    // Language toggle + copy click read latest text and preserve viewport scrollTop
    container.querySelector('.cospan-lang-btn').click();
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);
    const replyCard = container.querySelector('.cospan-qa-card[data-kind="reply"]');
    replyCard.querySelectorAll('.cospan-link-btn')[1].click();
    await flushMicrotasks();
    assert.equal(doc.copied.at(-1), longReply2);
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);

    // Collapsing query resets its scrollTop so the collapsed preview shows the top
    expandBars[0].click();
    assert.equal(queryVp.dataset.state, 'collapsed');
    assert.equal(queryVp.scrollTop, 0);
    assert.equal(replyVp.scrollTop, 95);

    // Transitioning to terminal hides cancel button without tearing down the detail drawer
    liveJob = { ...liveJob, status: 'done', finished_at: '2026-01-01T00:05:00Z' };
    liveDetail = { ...liveDetail, result_text: `${longReply2}\n- Done` };
    await board.refresh();
    await flushMicrotasks();
    assert.equal(container.querySelector('.cospan-task-detail'), detailWrap);
    assert.equal(container.querySelector('.cospan-cancel-btn').hidden, true);
    assert.equal(replyVp.scrollTop, 95);

    board.destroy();
  });
});

function collectText(node) {
  if (!node) return '';
  if (!node.children || node.children.length === 0) return String(node.textContent || '');
  return node.children.map(collectText).join('');
}

test('CospanBoard keeps scroll on reorder and settles queued/failed detail fetches', async () => {
  await withFakeBoardEnv(async ({ CospanBoard, doc, container }) => {
    const longPrompt = Array.from({ length: 10 }, (_, i) => `Line ${i + 1} prompt`).join('\n');
    const longReply = Array.from({ length: 10 }, (_, i) => `- Line ${i + 1} reply`).join('\n');
    let jobs = [
      { id: 'j-top', target: 'agy', status: 'running', caller_match: true },
      { id: 'j-bot', target: 'codex', status: 'running', caller_match: true },
    ];
    const resolvers = new Map();
    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      fetchBoard: async () => ({ workspace: '/ws', caller_session_id: 's1', jobs }),
      fetchDetail: (id) =>
        new Promise((resolve, reject) => {
          if (!resolvers.has(id)) resolvers.set(id, []);
          resolvers.get(id).push({ resolve, reject });
        }),
    });
    await flushMicrotasks();

    // Expand bottom card, load detail, expand both viewports, and scroll them down
    container.querySelectorAll('.cospan-task-summary')[1].click();
    resolvers
      .get('j-bot')
      .shift()
      .resolve({
        ok: true,
        prompt: longPrompt,
        progress: { latest_text: longReply },
      });
    await flushMicrotasks();
    const botCard = container.querySelectorAll('.cospan-task-card')[1];
    const qVp = botCard.querySelector('.cospan-qa-viewport[data-kind="query"]');
    const rVp = botCard.querySelector('.cospan-qa-viewport[data-kind="reply"]');
    botCard.querySelectorAll('.cospan-expand-bar').forEach((b) => b.click());
    qVp.scrollTop = 140;
    rVp.scrollTop = 85;

    // Reorder: j-bot moves above j-top (insertBefore resets descendants unless restored)
    jobs = [
      { id: 'j-bot', target: 'codex', status: 'running', caller_match: true },
      { id: 'j-top', target: 'agy', status: 'done', caller_match: true },
    ];
    await board.refresh();
    assert.equal(qVp.scrollTop, 140);
    assert.equal(rVp.scrollTop, 85);

    // While j-bot detail fetch is in flight, j-bot finishes AND sidebar hides: 0 hidden fetches
    jobs = [
      { id: 'j-bot', target: 'codex', status: 'done', caller_match: true },
      { id: 'j-top', target: 'agy', status: 'done', caller_match: true },
    ];
    await board.refresh();
    assert.equal(resolvers.get('j-bot').length, 1);
    doc.hidden = true;
    doc.emit('visibilitychange');
    resolvers
      .get('j-bot')
      .shift()
      .resolve({
        ok: true,
        prompt: longPrompt,
        progress: { latest_text: '' },
      });
    await flushMicrotasks();
    assert.equal(resolvers.get('j-bot').length, 0);

    // Reopening sidebar drains the queued terminal fetch; failure clears loadingDetail
    doc.hidden = false;
    doc.emit('visibilitychange');
    await flushMicrotasks();
    assert.equal(resolvers.get('j-bot').length, 1);
    container.querySelector('.cospan-lang-btn').click();
    assert.match(collectText(rVp), /Loading record|正在读取记录/);
    resolvers.get('j-bot').shift().reject(new Error('network blip'));
    await flushMicrotasks();
    assert.doesNotMatch(collectText(rVp), /Loading record|正在读取记录/);

    board.destroy();
  });
});
