'use strict';
{
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token') || '';
  let currentWorkspaces = params.getAll('workspace').filter(Boolean);
  // An omitted parameter inherits the launch session. An empty one explicitly clears it.
  let conversationParam = params.get('conversationId');
  const listeners = new Set();

  function parseCssColorLuminance(rawColor) {
    const c = String(rawColor || '').trim();
    const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
    if (hexMatch) {
      const hex = hexMatch[1];
      const full =
        hex.length === 3
          ? hex
              .split('')
              .map((ch) => ch + ch)
              .join('')
          : hex.slice(0, 6);
      const r = parseInt(full.slice(0, 2), 16);
      const g = parseInt(full.slice(2, 4), 16);
      const b = parseInt(full.slice(4, 6), 16);
      return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    }
    const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c);
    if (rgbMatch) {
      const r = Number(rgbMatch[1]);
      const g = Number(rgbMatch[2]);
      const b = Number(rgbMatch[3]);
      return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    }
    return null;
  }

  function applyThemeVariables(cssVariables) {
    if (!cssVariables || typeof cssVariables !== 'object') return;
    // A new font source replaces the previous alias even when the host switches keys.
    const fonts = ['--vscode-font-size', '--font-size'];
    if (fonts.some((key) => Object.hasOwn(cssVariables, key))) {
      for (const key of fonts) document.documentElement.style.removeProperty(key);
    }
    for (const [key, value] of Object.entries(cssVariables)) {
      if (fonts.includes(key) && Number.isFinite(value)) {
        document.documentElement.style.setProperty(key, `${value}px`);
      } else if (key.startsWith('--') && typeof value === 'string') {
        document.documentElement.style.setProperty(key, value);
      }
    }
    const bgSample =
      cssVariables['--background'] ||
      cssVariables['--editor-background'] ||
      cssVariables['--vscode-editor-background'] ||
      cssVariables['--vscode-sideBar-background'] ||
      '';
    const lum = parseCssColorLuminance(bgSample);
    if (lum !== null) {
      document.documentElement.dataset.cospanTheme = lum < 0.5 ? 'dark' : 'light';
    }
  }

  function currentState() {
    return {
      workspaceLabel: currentWorkspaces[0] || '',
      workspaceUris: currentWorkspaces.slice(),
      sessionId: conversationParam || null,
    };
  }

  function notifySubscribers() {
    for (const fn of listeners) {
      try {
        fn(currentState());
      } catch {
        /* ignore subscriber errors */
      }
    }
  }

  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'theme-change') {
      applyThemeVariables(data.payload && data.payload.cssVariables);
      return;
    }
    if (data.type === 'workspace-change') {
      const payload = data.payload || {};
      const next = Array.isArray(payload.workspaceUris)
        ? payload.workspaceUris.filter((uri) => typeof uri === 'string' && uri)
        : currentWorkspaces;
      const nextConv =
        payload.conversationId === undefined ? conversationParam : payload.conversationId || '';
      if (
        next.length !== currentWorkspaces.length ||
        next.some((uri, i) => uri !== currentWorkspaces[i]) ||
        nextConv !== conversationParam
      ) {
        currentWorkspaces = next;
        conversationParam = nextConv;
        notifySubscribers();
      }
    }
  });

  function buildHeaders(extra) {
    const headers = Object.assign({}, extra || {});
    if (token) headers['X-Sidecar-Token'] = token;
    return headers;
  }

  async function fetchJson(url, options) {
    const res = await fetch(url, options);
    let data;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data || {};
  }

  function fetchFromWorkspace(endpoint, fields) {
    const q = new URLSearchParams();
    for (const uri of currentWorkspaces) q.append('workspace', uri);
    if (conversationParam !== null) q.set('conversationId', conversationParam);
    for (const [key, value] of Object.entries(fields || {})) {
      if (value != null) q.set(key, value);
    }
    return fetchJson(`/api/${endpoint}?${q}`, { headers: buildHeaders() });
  }

  function mutateJob(action, id, repo) {
    return fetchJson(`/api/${action}`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ workspace: currentWorkspaces, id, repo }),
    });
  }

  function boot() {
    if (document.body) {
      document.body.style.margin = '0';
      document.body.style.padding = '0';
      document.body.style.height = '100vh';
      document.body.style.overflow = 'hidden';
      document.body.style.background = 'var(--background, transparent)';
    }
    const container = document.getElementById('cospan-root');
    if (!container || !window.CospanBoard) return;

    window.CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: currentState,
      subscribe(onUpdate) {
        listeners.add(onUpdate);
        return () => listeners.delete(onUpdate);
      },
      async fetchRepos() {
        try {
          return await fetchFromWorkspace('repos');
        } catch (err) {
          if (err && err.status === 404) err.code = 'SIDECAR_OUTDATED';
          throw err;
        }
      },
      fetchBoard({ scope, repo, kind, limit, offset, focusId } = {}) {
        return fetchFromWorkspace('board', { scope, repo, kind, limit, offset, focusId });
      },
      fetchDetail(jobId, repo) {
        return fetchFromWorkspace('job', { id: jobId, repo });
      },
      cancelJob(jobId, repo) {
        return mutateJob('cancel', jobId, repo);
      },
      deleteJob(jobId, repo) {
        return mutateJob('delete', jobId, repo);
      },
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
}
