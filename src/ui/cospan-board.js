/* global document, navigator, localStorage, IntersectionObserver, setTimeout, clearTimeout, setInterval, clearInterval */
const CospanBoard = (function () {
  const RUNNING_POLL_MS = 2000;
  const IDLE_POLL_MS = 8000;
  const TICK_MS = 1000;
  const LANG_STORAGE_KEY = 'cospan-board-lang';
  const CAP_STORAGE_KEY = 'cospan-board-cap-open';

  const I18N = {
    zh: {
      capSub: '跨宿主异步编排',
      capHintCopy: '点击任意工具复制指令',
      capHintInsert: '点击任意工具填入下方输入框',
      tasksTitle: '委派任务',
      scopeSession: '本会话',
      scopeWorkspace: '工作区',
      emptySessionTitle: '当前会话暂无委派任务',
      emptySessionSub: '同工作区其他会话仍有委派记录。',
      emptyWorkspaceTitle: '当前工作区暂无委派任务',
      emptyWorkspaceSub:
        '通过 AxisCrossWeave 向 agy / codex / claude / dsh / grok / cursor 派发任务或运行 flow 工作流时，会实时显示在这里。',
      waitingSessionTitle: '等待打开会话',
      showWorkspaceBtn: (n) => `查看工作区全部 (${n})`,
      queryLabel: '提问',
      replyLabel: '回复',
      expandText: '展开阅读',
      collapseText: '收起',
      copyText: '复制',
      copiedInline: '已复制',
      insertedInline: '已填入',
      loadingDetail: '正在读取记录…',
      noReplyYet: '正在等待目标助手输出…',
      liveWaiting: '等待首个工具调用…',
      continueCopy: '复制续接命令',
      continueInsert: '继续追问 · 填入输入框',
      traceCopy: '复制追踪命令',
      traceInsert: '查看追踪 · 填入输入框',
      cancelBtn: '停止任务',
      cancelingBtn: '正在停止…',
      readOnly: '只读',
      thisSession: '本会话',
      justNow: '刚刚',
      minsAgo: (m) => `${m} 分钟前`,
      todayAt: (hm) => `今天 ${hm}`,
      yesterdayAt: (hm) => `昨天 ${hm}`,
      refreshTip: '刷新当前工作区委派记录',
    },
    en: {
      capSub: 'Cross-harness delegation',
      capHintCopy: 'Click any target to copy its command',
      capHintInsert: 'Click any target to insert into input',
      tasksTitle: 'Tasks',
      scopeSession: 'Session',
      scopeWorkspace: 'Workspace',
      emptySessionTitle: 'No tasks in this session',
      emptySessionSub: 'Tasks delegated from other sessions exist in this workspace.',
      emptyWorkspaceTitle: 'No delegated tasks yet',
      emptyWorkspaceSub:
        'Tasks dispatched via AxisCrossWeave to agy, codex, claude, dsh, grok, cursor, or flow workflows appear here.',
      waitingSessionTitle: 'Waiting for active session',
      showWorkspaceBtn: (n) => `Show workspace (${n})`,
      queryLabel: 'Query',
      replyLabel: 'Reply',
      expandText: 'Expand',
      collapseText: 'Collapse',
      copyText: 'Copy',
      copiedInline: 'Copied',
      insertedInline: 'Inserted',
      loadingDetail: 'Loading record…',
      noReplyYet: 'Waiting for target output…',
      liveWaiting: 'Waiting for first tool call…',
      continueCopy: 'Copy continue',
      continueInsert: 'Continue in input',
      traceCopy: 'Copy trace',
      traceInsert: 'Inspect trace',
      cancelBtn: 'Cancel',
      cancelingBtn: 'Canceling…',
      readOnly: 'read-only',
      thisSession: 'this session',
      justNow: 'Just now',
      minsAgo: (m) => `${m}m ago`,
      todayAt: (hm) => `Today ${hm}`,
      yesterdayAt: (hm) => `Yesterday ${hm}`,
      refreshTip: 'Refresh workspace delegations',
    },
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgNode(markup) {
    const wrap = document.createElement('span');
    wrap.innerHTML = markup;
    return wrap.firstChild;
  }

  function pixelRowsSvg(rows, width, height, viewBox) {
    const rects = [];
    for (let y = 0; y < rows.length; y += 1) {
      const row = rows[y];
      let x = 0;
      while (x < row.length) {
        if (row[x] !== 'X') {
          x += 1;
          continue;
        }
        let end = x;
        while (end < row.length && row[end] === 'X') end += 1;
        rects.push(`<rect x="${x * 2}" y="${y * 2}" width="${(end - x) * 2}" height="2"/>`);
        x = end;
      }
    }
    return (
      `<svg width="${width}" height="${height}" viewBox="${viewBox}" shape-rendering="crispEdges" ` +
      `fill="currentColor" aria-hidden="true" style="flex:none;display:block">${rects.join('')}</svg>`
    );
  }

  const PIXEL_COSPAN_SVG =
    '<svg width="17" height="17" viewBox="0 0 20 20" fill="none" shape-rendering="crispEdges" aria-hidden="true">' +
    '<g fill="#3B35B5"><rect x="3" y="1" width="14" height="1"/><rect x="2" y="2" width="16" height="1"/>' +
    '<rect x="0" y="3" width="20" height="4"/><rect x="5" y="7" width="10" height="1"/>' +
    '<rect x="7" y="8" width="6" height="1"/><rect x="8" y="9" width="4" height="1"/>' +
    '<rect x="9" y="10" width="2" height="1"/><rect x="0" y="13" width="2" height="1"/>' +
    '<rect x="18" y="13" width="2" height="1"/><rect x="0" y="14" width="4" height="1"/>' +
    '<rect x="16" y="14" width="4" height="1"/><rect x="0" y="15" width="5" height="1"/>' +
    '<rect x="15" y="15" width="5" height="1"/><rect x="0" y="16" width="6" height="1"/>' +
    '<rect x="14" y="16" width="6" height="1"/><rect x="1" y="17" width="5" height="1"/>' +
    '<rect x="14" y="17" width="5" height="1"/><rect x="2" y="18" width="5" height="1"/>' +
    '<rect x="13" y="18" width="5" height="1"/><rect x="3" y="19" width="4" height="1"/>' +
    '<rect x="13" y="19" width="4" height="1"/></g>' +
    '<g fill="#4C46CC"><rect x="3" y="0" width="14" height="1"/><rect x="2" y="1" width="1" height="1"/>' +
    '<rect x="17" y="1" width="1" height="1"/><rect x="1" y="2" width="1" height="1"/>' +
    '<rect x="18" y="2" width="1" height="1"/></g>' +
    '<g fill="#00C48C"><rect x="0" y="7" width="5" height="1"/><rect x="0" y="8" width="7" height="1"/>' +
    '<rect x="0" y="9" width="8" height="1"/><rect x="0" y="10" width="9" height="1"/>' +
    '<rect x="0" y="11" width="10" height="1"/><rect x="0" y="12" width="9" height="1"/>' +
    '<rect x="2" y="13" width="6" height="1"/><rect x="4" y="14" width="4" height="1"/>' +
    '<rect x="5" y="15" width="3" height="1"/><rect x="6" y="16" width="1" height="2"/></g>' +
    '<g fill="#00B4FF"><rect x="15" y="7" width="5" height="1"/><rect x="13" y="8" width="7" height="1"/>' +
    '<rect x="12" y="9" width="8" height="1"/><rect x="11" y="10" width="9" height="1"/>' +
    '<rect x="10" y="11" width="10" height="1"/><rect x="11" y="12" width="9" height="1"/>' +
    '<rect x="12" y="13" width="6" height="1"/><rect x="12" y="14" width="4" height="1"/>' +
    '<rect x="12" y="15" width="3" height="1"/><rect x="13" y="16" width="1" height="2"/></g>' +
    '<g fill="#FFE03D"><rect x="9" y="12" width="2" height="1"/><rect x="8" y="13" width="4" height="3"/>' +
    '<rect x="7" y="16" width="6" height="4"/></g></svg>';

  const TARGET_PIXEL_SVGS = {
    agy:
      '<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">' +
      '<g fill="#3D85FC"><rect x="9" y="8" width="1" height="1"/><rect x="10" y="9" width="1" height="1"/>' +
      '<rect x="10" y="10" width="2" height="1"/><rect x="11" y="11" width="2" height="1"/>' +
      '<rect x="12" y="12" width="2" height="1"/></g>' +
      '<g fill="#64B6F5"><rect x="6" y="8" width="1" height="1"/><rect x="4" y="10" width="2" height="1"/>' +
      '<rect x="4" y="11" width="1" height="1"/><rect x="2" y="12" width="2" height="1"/></g>' +
      '<g fill="#85C64E"><rect x="5" y="4" width="1" height="1"/><rect x="5" y="5" width="2" height="1"/>' +
      '<rect x="4" y="6" width="2" height="1"/><rect x="4" y="7" width="1" height="1"/><rect x="4" y="8" width="1" height="1"/></g>' +
      '<g fill="#F6912E"><rect x="7" y="2" width="2" height="1"/><rect x="7" y="3" width="2" height="1"/>' +
      '<rect x="7" y="4" width="2" height="1"/><rect x="8" y="5" width="1" height="1"/></g>' +
      '<g fill="#955FA5"><rect x="9" y="6" width="3" height="1"/><rect x="11" y="7" width="1" height="1"/>' +
      '<rect x="11" y="8" width="1" height="1"/></g>' +
      '<g fill="#EF5441"><rect x="9" y="3" width="1" height="1"/><rect x="9" y="4" width="2" height="1"/>' +
      '<rect x="9" y="5" width="2" height="1"/></g>' +
      '<g fill="#6C73D8"><rect x="9" y="7" width="2" height="1"/><rect x="10" y="8" width="1" height="1"/>' +
      '<rect x="11" y="9" width="1" height="1"/><rect x="12" y="10" width="1" height="1"/></g>' +
      '<g fill="#D9B031"><rect x="6" y="3" width="1" height="1"/><rect x="6" y="4" width="1" height="1"/>' +
      '<rect x="7" y="5" width="1" height="1"/></g>' +
      '<g fill="#43AEAA"><rect x="6" y="6" width="1" height="1"/><rect x="5" y="7" width="2" height="1"/>' +
      '<rect x="5" y="8" width="1" height="1"/><rect x="4" y="9" width="2" height="1"/>' +
      '<rect x="3" y="10" width="1" height="1"/><rect x="3" y="11" width="1" height="1"/></g></svg>',
    codex:
      '<svg width="16" height="16" viewBox="0 0 20 20" shape-rendering="crispEdges" aria-hidden="true">' +
      '<g fill="#B1A7FF"><rect x="6" y="1" width="4" height="1"/><rect x="5" y="2" width="6" height="1"/>' +
      '<rect x="5" y="3" width="10" height="1"/></g>' +
      '<g fill="#8FA2FF"><rect x="4" y="4" width="12" height="1"/><rect x="2" y="5" width="15" height="1"/>' +
      '<rect x="1" y="6" width="16" height="1"/><rect x="1" y="7" width="16" height="1"/></g>' +
      '<g fill="#6E89FF"><rect x="1" y="8" width="5" height="1"/><rect x="8" y="8" width="9" height="1"/>' +
      '<rect x="1" y="9" width="6" height="1"/><rect x="9" y="9" width="9" height="1"/>' +
      '<rect x="2" y="10" width="6" height="1"/><rect x="10" y="10" width="9" height="1"/>' +
      '<rect x="3" y="11" width="4" height="1"/><rect x="9" y="11" width="10" height="1"/></g>' +
      '<g fill="#5064FF"><rect x="3" y="12" width="3" height="1"/><rect x="8" y="12" width="3" height="1"/>' +
      '<rect x="15" y="12" width="4" height="1"/><rect x="3" y="13" width="16" height="1"/>' +
      '<rect x="3" y="14" width="15" height="1"/><rect x="4" y="15" width="12" height="1"/></g>' +
      '<g fill="#3941FF"><rect x="5" y="16" width="10" height="1"/><rect x="9" y="17" width="6" height="1"/>' +
      '<rect x="10" y="18" width="4" height="1"/></g>' +
      '<g fill="#FFFFFF"><rect x="6" y="8" width="2" height="1"/><rect x="7" y="9" width="2" height="1"/>' +
      '<rect x="8" y="10" width="2" height="1"/><rect x="7" y="11" width="2" height="1"/>' +
      '<rect x="6" y="12" width="2" height="1"/><rect x="11" y="12" width="4" height="1"/></g></svg>',
    claude:
      '<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">' +
      '<g fill="#D97757"><rect x="2" y="3" width="12" height="1"/><rect x="2" y="4" width="12" height="1"/>' +
      '<rect x="2" y="5" width="2" height="1"/><rect x="5" y="5" width="6" height="1"/>' +
      '<rect x="12" y="5" width="2" height="1"/><rect x="2" y="6" width="2" height="1"/>' +
      '<rect x="5" y="6" width="6" height="1"/><rect x="12" y="6" width="2" height="1"/>' +
      '<rect x="0" y="7" width="16" height="1"/><rect x="0" y="8" width="16" height="1"/>' +
      '<rect x="2" y="9" width="12" height="1"/><rect x="2" y="10" width="12" height="1"/>' +
      '<rect x="3" y="11" width="1" height="1"/><rect x="5" y="11" width="1" height="1"/>' +
      '<rect x="10" y="11" width="1" height="1"/><rect x="12" y="11" width="1" height="1"/>' +
      '<rect x="3" y="12" width="1" height="1"/><rect x="5" y="12" width="1" height="1"/>' +
      '<rect x="10" y="12" width="1" height="1"/><rect x="12" y="12" width="1" height="1"/></g></svg>',
    dsh:
      '<svg width="17" height="15" viewBox="0 0 22 20" shape-rendering="crispEdges" aria-hidden="true">' +
      '<g fill="#5B6E8C"><rect x="10" y="2" width="2" height="1"/><rect x="15" y="2" width="1" height="1"/>' +
      '<rect x="4" y="3" width="7" height="1"/><rect x="15" y="3" width="2" height="1"/>' +
      '<rect x="20" y="3" width="2" height="1"/><rect x="2" y="4" width="5" height="1"/>' +
      '<rect x="15" y="4" width="1" height="1"/><rect x="19" y="4" width="2" height="1"/>' +
      '<rect x="1" y="5" width="3" height="1"/><rect x="1" y="6" width="2" height="1"/></g>' +
      '<g fill="#4285F4"><rect x="7" y="4" width="5" height="1"/><rect x="16" y="4" width="2" height="1"/>' +
      '<rect x="21" y="4" width="1" height="1"/><rect x="4" y="5" width="9" height="1"/>' +
      '<rect x="16" y="5" width="5" height="1"/><rect x="3" y="6" width="11" height="1"/>' +
      '<rect x="16" y="6" width="4" height="1"/><rect x="0" y="7" width="15" height="1"/>' +
      '<rect x="16" y="7" width="3" height="1"/><rect x="0" y="8" width="2" height="1"/>' +
      '<rect x="5" y="8" width="7" height="1"/><rect x="14" y="8" width="4" height="1"/>' +
      '<rect x="0" y="9" width="2" height="1"/><rect x="7" y="9" width="6" height="1"/>' +
      '<rect x="15" y="9" width="3" height="1"/><rect x="0" y="10" width="2" height="1"/>' +
      '<rect x="8" y="10" width="3" height="1"/><rect x="12" y="10" width="2" height="1"/>' +
      '<rect x="15" y="10" width="3" height="1"/><rect x="9" y="11" width="5" height="1"/>' +
      '<rect x="10" y="12" width="3" height="1"/></g>' +
      '<g fill="#2554A8"><rect x="0" y="11" width="2" height="1"/><rect x="14" y="11" width="3" height="1"/>' +
      '<rect x="1" y="12" width="2" height="1"/><rect x="13" y="12" width="3" height="1"/>' +
      '<rect x="1" y="13" width="2" height="1"/><rect x="11" y="13" width="4" height="1"/>' +
      '<rect x="2" y="14" width="2" height="1"/><rect x="7" y="14" width="2" height="1"/>' +
      '<rect x="12" y="14" width="4" height="1"/><rect x="3" y="15" width="14" height="1"/>' +
      '<rect x="4" y="16" width="9" height="1"/><rect x="6" y="17" width="6" height="1"/></g>' +
      '<g fill="#FFFFFF"><rect x="2" y="8" width="3" height="1"/><rect x="12" y="8" width="2" height="1"/>' +
      '<rect x="2" y="9" width="5" height="1"/><rect x="13" y="9" width="2" height="1"/>' +
      '<rect x="2" y="10" width="6" height="1"/><rect x="11" y="10" width="1" height="1"/>' +
      '<rect x="14" y="10" width="1" height="1"/><rect x="2" y="11" width="7" height="1"/>' +
      '<rect x="3" y="12" width="7" height="1"/><rect x="3" y="13" width="8" height="1"/>' +
      '<rect x="4" y="14" width="3" height="1"/><rect x="9" y="14" width="3" height="1"/></g></svg>',
    grok:
      '<svg width="16" height="16" viewBox="0 0 20 20" shape-rendering="crispEdges" aria-hidden="true">' +
      '<g fill="#475569"><rect x="4" y="0" width="12" height="1"/><rect x="2" y="1" width="2" height="1"/>' +
      '<rect x="16" y="1" width="2" height="1"/><rect x="1" y="2" width="1" height="2"/>' +
      '<rect x="18" y="2" width="1" height="2"/><rect x="0" y="4" width="1" height="6"/>' +
      '<rect x="19" y="4" width="1" height="6"/></g>' +
      '<g fill="#334155"><rect x="4" y="1" width="12" height="1"/><rect x="0" y="10" width="1" height="6"/>' +
      '<rect x="19" y="10" width="1" height="6"/><rect x="1" y="16" width="1" height="2"/>' +
      '<rect x="18" y="16" width="1" height="2"/><rect x="2" y="18" width="2" height="1"/>' +
      '<rect x="16" y="18" width="2" height="1"/><rect x="4" y="19" width="12" height="1"/></g>' +
      '<g fill="#1E293B"><rect x="2" y="2" width="16" height="1"/><rect x="2" y="3" width="14" height="1"/>' +
      '<rect x="17" y="3" width="1" height="1"/><rect x="1" y="4" width="7" height="1"/>' +
      '<rect x="13" y="4" width="2" height="1"/><rect x="17" y="4" width="2" height="1"/>' +
      '<rect x="1" y="5" width="5" height="1"/><rect x="12" y="5" width="2" height="1"/>' +
      '<rect x="16" y="5" width="3" height="1"/><rect x="1" y="6" width="4" height="2"/>' +
      '<rect x="8" y="6" width="5" height="1"/><rect x="7" y="7" width="5" height="1"/>' +
      '<rect x="15" y="6" width="4" height="2"/><rect x="1" y="8" width="3" height="2"/>' +
      '<rect x="6" y="8" width="5" height="1"/><rect x="13" y="8" width="1" height="1"/>' +
      '<rect x="6" y="9" width="4" height="1"/><rect x="12" y="9" width="2" height="1"/>' +
      '<rect x="16" y="8" width="3" height="2"/></g>' +
      '<g fill="#0F172A"><rect x="1" y="10" width="3" height="2"/><rect x="6" y="10" width="3" height="1"/>' +
      '<rect x="11" y="10" width="3" height="1"/><rect x="6" y="11" width="8" height="1"/>' +
      '<rect x="16" y="10" width="3" height="2"/><rect x="1" y="12" width="4" height="2"/>' +
      '<rect x="7" y="12" width="6" height="1"/><rect x="7" y="13" width="5" height="1"/>' +
      '<rect x="15" y="12" width="4" height="2"/><rect x="1" y="14" width="3" height="1"/>' +
      '<rect x="6" y="14" width="2" height="1"/><rect x="14" y="14" width="5" height="1"/>' +
      '<rect x="1" y="15" width="2" height="1"/><rect x="5" y="15" width="2" height="1"/>' +
      '<rect x="12" y="15" width="7" height="1"/><rect x="2" y="16" width="1" height="1"/>' +
      '<rect x="4" y="16" width="14" height="1"/><rect x="2" y="17" width="16" height="1"/>' +
      '<rect x="4" y="18" width="12" height="1"/></g>' +
      '<g fill="#CBD5E1"><rect x="12" y="4" width="1" height="1"/><rect x="9" y="10" width="1" height="1"/>' +
      '<rect x="7" y="15" width="1" height="1"/></g>' +
      '<g fill="#FFFFFF"><rect x="16" y="3" width="1" height="1"/><rect x="8" y="4" width="4" height="1"/>' +
      '<rect x="15" y="4" width="2" height="1"/><rect x="6" y="5" width="6" height="1"/>' +
      '<rect x="14" y="5" width="2" height="1"/><rect x="5" y="6" width="3" height="1"/>' +
      '<rect x="13" y="6" width="2" height="1"/><rect x="5" y="7" width="2" height="1"/>' +
      '<rect x="12" y="7" width="3" height="1"/><rect x="4" y="8" width="2" height="4"/>' +
      '<rect x="11" y="8" width="2" height="1"/><rect x="10" y="9" width="2" height="1"/>' +
      '<rect x="10" y="10" width="1" height="1"/><rect x="14" y="8" width="2" height="4"/>' +
      '<rect x="5" y="12" width="2" height="2"/><rect x="13" y="12" width="2" height="1"/>' +
      '<rect x="12" y="13" width="3" height="1"/><rect x="4" y="14" width="2" height="1"/>' +
      '<rect x="8" y="14" width="6" height="1"/><rect x="3" y="15" width="2" height="1"/>' +
      '<rect x="8" y="15" width="4" height="1"/><rect x="3" y="16" width="1" height="1"/></g></svg>',
    flow:
      '<svg width="16" height="16" viewBox="0 0 20 20" shape-rendering="crispEdges" aria-hidden="true">' +
      '<g fill="#3B35B5"><rect x="3" y="1" width="14" height="1"/><rect x="2" y="2" width="16" height="1"/>' +
      '<rect x="0" y="3" width="20" height="14"/><rect x="1" y="17" width="18" height="1"/>' +
      '<rect x="2" y="18" width="16" height="1"/><rect x="3" y="19" width="14" height="1"/></g>' +
      '<g fill="#4C46CC"><rect x="3" y="0" width="14" height="1"/><rect x="2" y="1" width="1" height="1"/>' +
      '<rect x="17" y="1" width="1" height="1"/><rect x="1" y="2" width="1" height="1"/>' +
      '<rect x="18" y="2" width="1" height="1"/></g>' +
      '<g fill="#9DB0FF"><rect x="4" y="8" width="1" height="1"/><rect x="5" y="7" width="1" height="1"/>' +
      '<rect x="4" y="11" width="1" height="1"/><rect x="5" y="12" width="1" height="1"/>' +
      '<rect x="9" y="4" width="1" height="1"/><rect x="10" y="3" width="1" height="1"/>' +
      '<rect x="9" y="15" width="1" height="1"/><rect x="10" y="16" width="1" height="1"/>' +
      '<rect x="9" y="7" width="1" height="1"/><rect x="10" y="8" width="1" height="1"/>' +
      '<rect x="9" y="12" width="1" height="1"/><rect x="10" y="11" width="1" height="1"/>' +
      '<rect x="14" y="5" width="1" height="2"/><rect x="15" y="7" width="1" height="1"/>' +
      '<rect x="14" y="9" width="2" height="1"/><rect x="14" y="13" width="1" height="2"/>' +
      '<rect x="15" y="12" width="1" height="1"/></g>' +
      '<rect x="1" y="9" width="3" height="2" fill="#FFFFFF"/>' +
      '<rect x="6" y="5" width="3" height="3" fill="#00C48C"/>' +
      '<rect x="6" y="12" width="3" height="3" fill="#00B4FF"/>' +
      '<rect x="11" y="2" width="3" height="3" fill="#00C48C"/>' +
      '<rect x="11" y="9" width="3" height="2" fill="#FFFFFF"/>' +
      '<rect x="11" y="15" width="3" height="3" fill="#00B4FF"/>' +
      '<rect x="16" y="8" width="3" height="4" fill="#FFE03D"/></svg>',
  };

  const QUERY_GLYPH_SVG = pixelRowsSvg(
    ['.XXXXX.', 'XXXXXXX', 'XX.X.XX', 'XXXXXXX', '.XXXXX.', '.XX....', '.X.....'],
    14,
    14,
    '0 0 14 14'
  );
  const REPLY_GLYPH_SVG = pixelRowsSvg(
    ['XXXX..', 'XXXXX.', 'XXXXXX', 'X....X', 'XXXXXX', 'X...XX', 'XXXXXX'],
    14,
    14,
    '-1 0 14 14'
  );
  const TASKS_GLYPH_SVG = pixelRowsSvg(
    ['XX.XXXX', '.......', 'XX.XXXX', '.......', 'XX.XXX.'],
    14,
    14,
    '0 -2 14 14'
  );
  const REFRESH_GLYPH_SVG = pixelRowsSvg(
    ['.XXXX.X', 'X....XX', '....XXX', '.......', 'XXX....', 'XX....X', 'X.XXXX.'],
    14,
    14,
    '0 0 14 14'
  );

  const PIXEL_ZH_SVG = pixelRowsSvg(
    ['...X...', 'XXXXXXX', 'X..X..X', 'X..X..X', 'XXXXXXX', '...X...', '...X...', '...X...'],
    10.5,
    12,
    '0 0 14 16'
  );
  const PIXEL_SLASH_SVG = pixelRowsSvg(
    ['....', '...X', '..X.', '..X.', '.X..', '.X..', 'X...', '....'],
    6,
    12,
    '0 0 8 16'
  );
  const PIXEL_EN_SVG = pixelRowsSvg(
    [
      '...........',
      'XXXXX.X...X',
      'X.....XX..X',
      'XXXX..X.X.X',
      'X.....X..XX',
      'X.....X...X',
      'XXXXX.X...X',
      '...........',
    ],
    16.5,
    12,
    '0 0 22 16'
  );

  const CHECK_INLINE_SVG =
    '<svg width="11" height="11" viewBox="0 0 14 14" fill="none" aria-hidden="true">' +
    '<path d="M2.5 7.4L5.6 10.5L11.5 3.8" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function createDisclosureEl(open, size) {
    const px = size === 'sm' ? 14 : 16;
    const span = el('span', 'cospan-disclosure');
    span.dataset.open = String(Boolean(open));
    span.dataset.size = size || 'md';
    span.setAttribute('aria-hidden', 'true');
    const main = open ? '#F6912E' : 'var(--cospan-muted)';
    const dot = open ? '#F6912E' : 'var(--cospan-border-strong)';
    span.appendChild(
      svgNode(
        `<svg width="${px}" height="${px}" viewBox="0 0 16 16" shape-rendering="crispEdges">` +
          `<rect x="2" y="7" width="2" height="2" fill="${dot}"/>` +
          `<g fill="${main}">` +
          '<rect x="6" y="3" width="2" height="10"/><rect x="8" y="5" width="2" height="6"/>' +
          '<rect x="10" y="6" width="2" height="4"/><rect x="12" y="7" width="2" height="2"/>' +
          '</g></svg>'
      )
    );
    return span;
  }

  function createPixelStatusIcon(status) {
    const s = String(status || 'done').toLowerCase();
    const wrap = el('span', 'cospan-status-icon-wrap');
    if (s === 'running' || s === 'queued') {
      wrap.classList.add('cospan-pixel-hourglass');
      wrap.title = 'Running';
      wrap.appendChild(
        svgNode(
          '<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">' +
            '<g fill="var(--cospan-secondary)">' +
            '<rect x="2" y="1" width="12" height="2"/><rect x="2" y="13" width="12" height="2"/>' +
            '<rect x="3" y="3" width="2" height="3"/><rect x="11" y="3" width="2" height="3"/>' +
            '<rect x="5" y="6" width="2" height="2"/><rect x="9" y="6" width="2" height="2"/>' +
            '<rect x="5" y="8" width="2" height="2"/><rect x="9" y="8" width="2" height="2"/>' +
            '<rect x="3" y="10" width="2" height="3"/><rect x="11" y="10" width="2" height="3"/></g>' +
            '<g fill="#FBBC04"><rect x="7" y="5" width="2" height="2"/>' +
            '<rect x="7" y="8" width="2" height="2"/><rect x="5" y="10" width="6" height="3"/></g></svg>'
        )
      );
      return wrap;
    }
    const palette =
      s === 'error' || s === 'crashed'
        ? {
            color: '#C8553D',
            title: 'Failed',
            glyph:
              '<rect x="5" y="5" width="2" height="2"/><rect x="9" y="5" width="2" height="2"/><rect x="7" y="7" width="2" height="2"/><rect x="5" y="9" width="2" height="2"/><rect x="9" y="9" width="2" height="2"/>',
          }
        : s === 'canceled' || s === 'cancelled'
          ? {
              color: '#6E7781',
              title: 'Canceled',
              glyph: '<rect x="5" y="7" width="6" height="2"/>',
            }
          : s === 'attention'
            ? {
                color: '#E3B04B',
                title: 'Attention',
                glyph:
                  '<rect x="7" y="4" width="2" height="5"/><rect x="7" y="10" width="2" height="2"/>',
              }
            : {
                color: '#34A853',
                title: 'Completed',
                glyph:
                  '<rect x="4" y="8" width="2" height="2"/><rect x="6" y="10" width="2" height="2"/>' +
                  '<rect x="8" y="7" width="2" height="3"/><rect x="10" y="5" width="2" height="2"/>',
              };
    wrap.title = palette.title;
    wrap.appendChild(
      svgNode(
        `<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">` +
          `<rect x="4" y="2" width="8" height="12" fill="${palette.color}" fill-opacity="0.14"/>` +
          `<rect x="2" y="4" width="12" height="8" fill="${palette.color}" fill-opacity="0.14"/>` +
          `<g fill="${palette.color}" fill-opacity="0.85">` +
          '<rect x="4" y="1" width="8" height="1"/><rect x="4" y="14" width="8" height="1"/>' +
          '<rect x="1" y="4" width="1" height="8"/><rect x="14" y="4" width="1" height="8"/>' +
          '<rect x="2" y="2" width="2" height="2"/><rect x="12" y="2" width="2" height="2"/>' +
          '<rect x="2" y="12" width="2" height="2"/><rect x="12" y="12" width="2" height="2"/>' +
          `</g><g fill="${palette.color}">${palette.glyph}</g></svg>`
      )
    );
    return wrap;
  }

  function readSavedLang() {
    try {
      const saved = localStorage.getItem(LANG_STORAGE_KEY);
      if (saved === 'zh' || saved === 'en') return saved;
    } catch {
      /* ignore */
    }
    if (typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '')) return 'zh';
    return 'en';
  }

  function readSavedCapOpen() {
    try {
      const saved = localStorage.getItem(CAP_STORAGE_KEY);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    } catch {
      /* ignore */
    }
    return false;
  }

  function formatClockDuration(ms) {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${String(rem).padStart(2, '0')}`;
  }

  function formatTimeTag(isoStr, t) {
    if (!isoStr) return '';
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return '';
    const now = new Date();
    const d = new Date(ms);
    const diffSec = Math.floor((now.getTime() - ms) / 1000);
    if (diffSec >= 0 && diffSec < 60) return t.justNow;
    if (diffSec >= 60 && diffSec < 3600) return t.minsAgo(Math.floor(diffSec / 60));
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) return t.todayAt(hm);
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const isYest =
      d.getFullYear() === yest.getFullYear() &&
      d.getMonth() === yest.getMonth() &&
      d.getDate() === yest.getDate();
    if (isYest) return t.yesterdayAt(hm);
    if (d.getFullYear() === now.getFullYear()) {
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function shortModelLabel(model, effort) {
    const base = String(model || '').trim();
    if (!base) return effort ? `default · ${effort}` : 'default';
    const compact = base
      .replace(/^gemini-/, '')
      .replace(/^deepseek-/, '')
      .replace(/^claude-/, '')
      .replace(/^gpt-/, '')
      .replace(/^grok-/, '');
    if (effort && !compact.endsWith(`-${effort}`)) return `${compact} · ${effort}`;
    return compact;
  }

  function formatWorkspaceLabel(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'Active workspace';
    const parts = s.replace(/\/+$/, '').split('/').filter(Boolean);
    if (parts.length <= 2) return s;
    return `…/${parts.slice(-2).join('/')}`;
  }

  function formatActivityItem(act) {
    if (!act) return '';
    if (typeof act === 'string') return act.trim();
    const tool = String(act.tool || act.kind || act.label || 'step').trim();
    let detail = '';
    const rawPreview = act.input_preview || act.detail || '';
    if (typeof rawPreview === 'string' && rawPreview.trim()) {
      const trimmed = rawPreview.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          const candidate =
            parsed.Path ||
            parsed.path ||
            parsed.file_path ||
            parsed.filePath ||
            parsed.target_file ||
            parsed.CommandLine ||
            parsed.command ||
            parsed.query ||
            '';
          if (typeof candidate === 'string' && candidate.trim()) {
            const parts = candidate.trim().split(/[/\\]/);
            detail = parts[parts.length - 1] || candidate.trim();
          }
        } catch {
          /* ignore */
        }
      }
      if (!detail) detail = trimmed.slice(0, 36);
    }
    return detail ? `${tool}: ${detail.slice(0, 36)}` : tool;
  }

  function collapseActivities(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const act of list) {
      const label = formatActivityItem(act);
      if (!label) continue;
      const prev = out[out.length - 1];
      if (prev && prev.label === label) prev.count += 1;
      else out.push({ label, count: 1 });
    }
    return out.reverse();
  }

  function appendInlineRichNodes(parent, line) {
    const parts = String(line).split(/(`[^`]+`|\*\*[^*]+\*\*)/gu);
    for (const part of parts) {
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        parent.appendChild(el('code', 'cospan-md-code-inline', part.slice(1, -1)));
      } else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        parent.appendChild(el('strong', '', part.slice(2, -2)));
      } else if (part) {
        parent.appendChild(document.createTextNode(part));
      }
    }
  }

  function renderFormattedMarkdown(rawText) {
    const text = String(rawText || '').trim();
    const root = el('div', 'cospan-md');
    if (!text) return root;
    const lines = text.split(/\r?\n/u);
    let listEl = null;
    let inCode = false;
    let codeLines = [];

    const flushList = () => {
      if (listEl) {
        root.appendChild(listEl);
        listEl = null;
      }
    };

    for (const line of lines) {
      if (line.trim().startsWith('```')) {
        flushList();
        if (inCode) {
          root.appendChild(el('pre', 'cospan-md-pre', codeLines.join('\n')));
          codeLines = [];
          inCode = false;
        } else {
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeLines.push(line);
        continue;
      }
      const trimmed = line.trim();
      if (!trimmed) {
        flushList();
        continue;
      }
      const hMatch = /^(#{1,4})\s+(.+)$/u.exec(trimmed);
      if (hMatch) {
        flushList();
        const hEl = el('div', 'cospan-md-h');
        appendInlineRichNodes(hEl, hMatch[2]);
        root.appendChild(hEl);
        continue;
      }
      const bMatch = /^(?:[-*]|\d+\.)\s+(.+)$/u.exec(trimmed);
      if (bMatch) {
        if (!listEl) listEl = el('ul', 'cospan-md-list');
        const li = el('li');
        appendInlineRichNodes(li, bMatch[1]);
        listEl.appendChild(li);
        continue;
      }
      flushList();
      const pEl = el('p', 'cospan-md-p');
      appendInlineRichNodes(pEl, trimmed);
      root.appendChild(pEl);
    }
    flushList();
    if (codeLines.length > 0) root.appendChild(el('pre', 'cospan-md-pre', codeLines.join('\n')));
    return root;
  }

  async function copyTextSafe(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      /* ignore */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function isLongBlock(text, maxLines, maxChars) {
    if (!text) return false;
    return text.split(/\r?\n/u).length > maxLines || text.length > maxChars;
  }

  function mount(container, adapter) {
    if (!container) throw new Error('CospanBoard.mount requires a container element');
    const host = adapter && adapter.host === 'dsh' ? 'dsh' : 'agy';
    const initial = (adapter && adapter.getInitialState && adapter.getInitialState()) || {};

    const state = {
      destroyed: false,
      lang: readSavedLang(),
      capExpanded: readSavedCapOpen(),
      scope: 'workspace',
      userPinnedScope: false,
      lastAutoSessionId: initial.sessionId || null,
      workspace: initial.workspaceLabel || '',
      callerSessionId: initial.sessionId || null,
      jobs: [],
      notice: '',
      error: '',
      manualRefreshing: false,
      inFlight: false,
      queuedRefresh: false,
      expanded: new Set(),
      expandedBlocks: new Set(),
      details: new Map(),
      detailLoading: new Set(),
      detailQueued: new Set(),
      canceling: new Set(),
      copiedKeys: new Set(),
      pollTimer: null,
      tickTimer: null,
    };

    const t = () => I18N[state.lang] || I18N.en;

    container.textContent = '';
    const root = el('div', 'cospan-board');
    root.dataset.cospanHost = host;
    const scrollEl = el('div', 'cospan-scroll');
    root.appendChild(scrollEl);
    container.appendChild(root);

    // CUJ 1: Collapsible Quick Dispatch Card
    const capCard = el('div', 'cospan-cap-card');
    const capHeader = el('div', 'cospan-cap-header');
    const capToggle = el('button', 'cospan-cap-toggle');
    capToggle.type = 'button';
    let capChevron = createDisclosureEl(state.capExpanded, 'md');
    const capLogo = svgNode(PIXEL_COSPAN_SVG);
    const capTitle = el('span', 'cospan-cap-title', 'cospan');
    const capSub = el('span', 'cospan-cap-subtitle');
    capToggle.append(capChevron, capLogo, capTitle, capSub);

    const langBtn = el('button', 'cospan-lang-btn cospan-mono');
    langBtn.type = 'button';
    langBtn.title = '切换中英文 (中 / EN)';
    const zhOpt = el('span', 'cospan-lang-opt');
    zhOpt.appendChild(svgNode(PIXEL_ZH_SVG));
    const slashOpt = el('span', 'cospan-lang-sep');
    slashOpt.appendChild(svgNode(PIXEL_SLASH_SVG));
    const enOpt = el('span', 'cospan-lang-opt');
    enOpt.appendChild(svgNode(PIXEL_EN_SVG));
    langBtn.append(zhOpt, slashOpt, enOpt);
    const capActions = el('div', 'cospan-cap-header-actions');
    capActions.appendChild(langBtn);
    capHeader.append(capToggle, capActions);

    const capBody = el('div', 'cospan-cap-body');
    const capGrid = el('div', 'cospan-cap-grid');
    const capHintRow = el('div', 'cospan-cap-hint');
    capBody.append(capGrid, capHintRow);
    capCard.append(capHeader, capBody);

    // CUJ 2: Delegated Tasks Section
    const section = el('div', 'cospan-section');
    const sectionBar = el('div', 'cospan-section-bar');
    const sectionTitle = el('span', 'cospan-section-title');
    const sectionGlyph = el('span', 'cospan-section-glyph');
    sectionGlyph.appendChild(svgNode(TASKS_GLYPH_SVG));
    const sectionTitleText = el('span');
    sectionTitle.append(sectionGlyph, sectionTitleText);

    const sectionControls = el('div', 'cospan-section-controls');
    const segmented = el('div', 'cospan-segmented');
    segmented.setAttribute('role', 'tablist');

    const sessionBtn = el('button', 'cospan-seg-btn');
    sessionBtn.type = 'button';
    const sessionBtnText = el('span');
    const sessionCountEl = el('span', 'cospan-seg-count cospan-mono', '0');
    sessionBtn.append(sessionBtnText, sessionCountEl);

    const workspaceBtn = el('button', 'cospan-seg-btn');
    workspaceBtn.type = 'button';
    const workspaceBtnText = el('span');
    const workspaceCountEl = el('span', 'cospan-seg-count cospan-mono', '0');
    workspaceBtn.append(workspaceBtnText, workspaceCountEl);
    segmented.append(sessionBtn, workspaceBtn);

    const refreshBtn = el('button', 'cospan-icon-btn cospan-mono');
    refreshBtn.type = 'button';
    const refreshGlyph = el('span', 'cospan-refresh-glyph');
    refreshGlyph.appendChild(svgNode(REFRESH_GLYPH_SVG));
    refreshBtn.appendChild(refreshGlyph);

    sectionControls.append(segmented, refreshBtn);
    sectionBar.append(sectionTitle, sectionControls);

    const workspaceStrip = el('div', 'cospan-workspace-strip cospan-mono');
    const errorBanner = el('div', 'cospan-error-banner');
    errorBanner.hidden = true;
    const listEl = el('div', 'cospan-task-list');
    section.append(sectionBar, workspaceStrip, errorBanner, listEl);
    scrollEl.append(capCard, section);

    const cardRecords = new Map();
    let capGridSig = '';

    function markCopied(key) {
      state.copiedKeys.add(key);
      renderAll();
      setTimeout(() => {
        if (state.destroyed) return;
        state.copiedKeys.delete(key);
        renderAll();
      }, 1500);
    }

    async function triggerDraftOrCopy(text, copyKey) {
      if (adapter && typeof adapter.prefillInput === 'function') {
        try {
          await adapter.prefillInput(text);
        } catch {
          /* ignore */
        }
      }
      await copyTextSafe(text);
      markCopied(copyKey);
    }

    function applyScopeSelection(nextScope, pinned) {
      state.scope = nextScope === 'session' ? 'session' : 'workspace';
      if (pinned) state.userPinnedScope = true;
      renderAll();
    }

    capToggle.addEventListener('click', () => {
      state.capExpanded = !state.capExpanded;
      try {
        localStorage.setItem(CAP_STORAGE_KEY, String(state.capExpanded));
      } catch {
        /* ignore */
      }
      renderHeaderAndCaps();
    });

    langBtn.addEventListener('click', () => {
      state.lang = state.lang === 'zh' ? 'en' : 'zh';
      try {
        localStorage.setItem(LANG_STORAGE_KEY, state.lang);
      } catch {
        /* ignore */
      }
      renderAll();
    });

    sessionBtn.addEventListener('click', () => applyScopeSelection('session', true));
    workspaceBtn.addEventListener('click', () => applyScopeSelection('workspace', true));
    refreshBtn.addEventListener('click', () => {
      void handleManualRefresh();
    });

    async function loadDetail(jobId, force) {
      if (state.destroyed || !adapter || !adapter.fetchDetail) return;
      if (state.detailLoading.has(jobId)) {
        if (force) state.detailQueued.add(jobId);
        return;
      }
      state.detailLoading.add(jobId);
      try {
        const detail = await adapter.fetchDetail(jobId);
        if (!state.destroyed && detail && detail.ok !== false) {
          state.details.set(jobId, detail);
        }
      } catch {
        /* ignore */
      } finally {
        state.detailLoading.delete(jobId);
      }
      if (state.destroyed) return;
      renderCardById(jobId);
      if (state.detailQueued.has(jobId)) {
        const stillRelevant = state.expanded.has(jobId) && state.jobs.some((j) => j.id === jobId);
        if (!stillRelevant) {
          state.detailQueued.delete(jobId);
        } else if (isVisible()) {
          state.detailQueued.delete(jobId);
          void loadDetail(jobId, false);
        }
      }
    }

    async function handleCancel(jobId) {
      if (state.destroyed || !adapter || !adapter.cancelJob || state.canceling.has(jobId)) return;
      state.canceling.add(jobId);
      renderCardById(jobId);
      try {
        const res = await adapter.cancelJob(jobId);
        if (res && res.ok === false && res.message) state.error = res.message;
      } catch (err) {
        state.error = (err && err.message) || 'Failed to cancel task.';
      } finally {
        state.canceling.delete(jobId);
        await refresh();
      }
    }

    function updateLiveStrip(strip, detailRec, job, detail) {
      const tr = t();
      const isRunning = job.status === 'running';
      const acts =
        (detail && detail.progress && detail.progress.recent_activities) ||
        job.recent_activities ||
        [];
      const visible = isRunning || acts.length > 0;
      strip.hidden = !visible;
      if (!visible) return;

      const steps = collapseActivities(acts);
      const nextSig = JSON.stringify([steps, steps.length === 0 ? tr.liveWaiting : '']);
      if (detailRec.liveSig === nextSig) return;
      detailRec.liveSig = nextSig;
      strip.textContent = '';
      if (steps.length === 0) {
        const ph = el('span', 'cospan-step-pill is-current is-placeholder');
        ph.appendChild(el('span', 'cospan-step-pill-label', tr.liveWaiting));
        strip.appendChild(ph);
        return;
      }
      steps.forEach((step, idx) => {
        const pill = el('span', idx === 0 ? 'cospan-step-pill is-current' : 'cospan-step-pill');
        pill.title = step.label;
        pill.appendChild(el('span', 'cospan-step-pill-label', step.label));
        if (step.count > 1) {
          pill.appendChild(el('span', 'cospan-step-pill-count cospan-mono', `×${step.count}`));
        }
        strip.appendChild(pill);
      });
    }

    function createQaCardRecord(kind, jobId, blockKey, isReply) {
      const card = el('div', 'cospan-qa-card');
      card.dataset.kind = kind;

      const head = el('div', 'cospan-qa-head');
      const badge = el('span', 'cospan-qa-badge');
      const glyph = el('span', 'cospan-qa-glyph');
      glyph.dataset.kind = kind;
      glyph.appendChild(svgNode(isReply ? REPLY_GLYPH_SVG : QUERY_GLYPH_SVG));
      const labelEl = el('span', '');
      badge.append(glyph, labelEl);

      const actions = el('div', 'cospan-qa-actions');
      const toggleBlock = (ev) => {
        ev.stopPropagation();
        if (state.expandedBlocks.has(blockKey)) state.expandedBlocks.delete(blockKey);
        else state.expandedBlocks.add(blockKey);
        renderCardById(jobId);
      };

      const expHead = el('button', 'cospan-link-btn');
      expHead.type = 'button';
      expHead.hidden = true;
      expHead.addEventListener('click', toggleBlock);

      const copyKey = `copy:${blockKey}`;
      const copyBtn = el('button', 'cospan-link-btn');
      copyBtn.type = 'button';

      const viewport = el('div', 'cospan-qa-viewport');
      viewport.dataset.kind = kind;

      const expBar = el('button', 'cospan-expand-bar');
      expBar.type = 'button';
      expBar.hidden = true;
      expBar.addEventListener('click', toggleBlock);

      const qaRec = {
        card,
        labelEl,
        expHead,
        copyBtn,
        viewport,
        expBar,
        isReply,
        blockKey,
        copyKey,
        currentText: '',
        labelText: '',
        expLabel: '',
        copySig: '',
        textSig: null,
        viewState: '',
      };

      copyBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void copyTextSafe(qaRec.currentText).then((ok) => {
          if (ok && !state.destroyed) markCopied(copyKey);
        });
      });

      actions.append(expHead, copyBtn);
      head.append(badge, actions);
      card.append(head, viewport, expBar);
      return qaRec;
    }

    function updateQaCardRecord(qaRec, text) {
      const tr = t();
      const safeText = String(text || '');
      qaRec.currentText = safeText;

      const nextLabel = qaRec.isReply ? tr.replyLabel : tr.queryLabel;
      if (qaRec.labelText !== nextLabel) {
        qaRec.labelEl.textContent = nextLabel;
        qaRec.labelText = nextLabel;
      }

      const long = qaRec.isReply ? isLongBlock(safeText, 6, 280) : isLongBlock(safeText, 3, 150);
      const isExp = state.expandedBlocks.has(qaRec.blockKey);

      qaRec.expHead.hidden = !long;
      qaRec.expBar.hidden = !long;
      if (long) {
        const nextExpLabel = isExp ? `${tr.collapseText} ▴` : `${tr.expandText} ▾`;
        if (qaRec.expLabel !== nextExpLabel) {
          qaRec.expHead.textContent = nextExpLabel;
          qaRec.expBar.textContent = nextExpLabel;
          qaRec.expLabel = nextExpLabel;
        }
      }

      const copied = state.copiedKeys.has(qaRec.copyKey);
      const copyLabel = copied ? tr.copiedInline : tr.copyText;
      const nextCopySig = `${copied}:${copyLabel}`;
      if (qaRec.copySig !== nextCopySig) {
        qaRec.copySig = nextCopySig;
        qaRec.copyBtn.dataset.copied = String(copied);
        qaRec.copyBtn.textContent = '';
        if (copied) {
          qaRec.copyBtn.append(svgNode(CHECK_INLINE_SVG), el('span', '', copyLabel));
        } else {
          qaRec.copyBtn.appendChild(el('span', '', copyLabel));
        }
      }

      const nextState = !long ? 'short' : isExp ? 'expanded' : 'collapsed';
      if (qaRec.viewState !== nextState) {
        qaRec.viewport.dataset.state = nextState;
        qaRec.viewState = nextState;
        if (nextState !== 'expanded') {
          qaRec.viewport.scrollTop = 0;
        }
      }

      if (qaRec.textSig !== safeText) {
        const prevTop = qaRec.viewport.scrollTop || 0;
        if (qaRec.isReply) {
          const mdNode = renderFormattedMarkdown(safeText);
          if (typeof qaRec.viewport.replaceChildren === 'function') {
            qaRec.viewport.replaceChildren(mdNode);
          } else {
            qaRec.viewport.textContent = '';
            qaRec.viewport.appendChild(mdNode);
          }
        } else {
          qaRec.viewport.textContent = safeText;
        }
        if (nextState === 'expanded' && prevTop > 0) {
          qaRec.viewport.scrollTop = prevTop;
        }
        qaRec.textSig = safeText;
      }
    }

    function createDetailRecord(jobId) {
      const wrap = el('div', 'cospan-task-detail');
      const liveStrip = el('div', 'cospan-live-strip');
      liveStrip.hidden = true;

      const qaStack = el('div', 'cospan-qa-stack');
      const queryCard = createQaCardRecord('query', jobId, `${jobId}:q`, false);
      const replyCard = createQaCardRecord('reply', jobId, `${jobId}:r`, true);
      qaStack.append(queryCard.card, replyCard.card);

      const filesList = el('div', 'cospan-files-list');
      filesList.hidden = true;

      const footer = el('div', 'cospan-continue-bar');
      const meta = el('div', 'cospan-footer-meta');
      const footerActions = el('div', 'cospan-footer-actions');

      const cancelBtn = el('button', 'cospan-cancel-btn');
      cancelBtn.type = 'button';
      cancelBtn.hidden = true;
      cancelBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void handleCancel(jobId);
      });

      const contBtn = el('button', 'cospan-continue-btn');
      contBtn.type = 'button';

      const detailRec = {
        wrap,
        liveStrip,
        queryCard,
        replyCard,
        filesList,
        meta,
        cancelBtn,
        contBtn,
        liveSig: '',
        filesSig: '',
        metaSig: '',
        cancelSig: '',
        contSig: '',
        contDraft: '',
        contKey: '',
      };

      contBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void triggerDraftOrCopy(detailRec.contDraft, detailRec.contKey);
      });

      footerActions.append(cancelBtn, contBtn);
      footer.append(meta, footerActions);
      wrap.append(liveStrip, qaStack, filesList, footer);
      return detailRec;
    }

    function updateDetailRecord(detailRec, job) {
      const tr = t();
      const detail = state.details.get(job.id);
      const isRunning = job.status === 'running';

      updateLiveStrip(detailRec.liveStrip, detailRec, job, detail);

      const qText = (detail && detail.prompt) || job.prompt_preview || job.id;
      const rText = isRunning
        ? (detail && detail.progress && detail.progress.latest_text) ||
          job.latest_text ||
          tr.noReplyYet
        : (detail && detail.result_text) ||
          (detail && detail.progress && detail.progress.latest_text) ||
          job.latest_text ||
          (detail && detail.log_tail) ||
          (state.detailLoading.has(job.id) ? tr.loadingDetail : tr.noReplyYet);

      updateQaCardRecord(detailRec.queryCard, qText);
      updateQaCardRecord(detailRec.replyCard, rText);

      const files =
        (detail && detail.progress && detail.progress.touched_files) || job.touched_files || [];
      const visibleFiles = files.slice(0, 8);
      detailRec.filesList.hidden = visibleFiles.length === 0;
      if (visibleFiles.length > 0) {
        const nextFilesSig = JSON.stringify(visibleFiles);
        if (detailRec.filesSig !== nextFilesSig) {
          detailRec.filesSig = nextFilesSig;
          detailRec.filesList.textContent = '';
          for (const f of visibleFiles) {
            detailRec.filesList.appendChild(el('span', 'cospan-file-pill cospan-mono', f));
          }
        }
      }

      const nextMetaSig = JSON.stringify([
        job.id,
        job.flow_id || '',
        job.flow_stage || '',
        job.target || '',
        job.conversation_id || '',
      ]);
      if (detailRec.metaSig !== nextMetaSig) {
        detailRec.metaSig = nextMetaSig;
        detailRec.meta.textContent = '';
        detailRec.meta.appendChild(el('span', 'cospan-meta-chip cospan-mono', job.id));
        if (job.flow_id && job.target !== 'flow') {
          const flowChip = el('span', 'cospan-meta-chip cospan-mono', job.flow_id);
          flowChip.title = `Flow: ${job.flow_id}${job.flow_stage ? ` · ${job.flow_stage}` : ''}`;
          detailRec.meta.appendChild(flowChip);
        }
        if (job.conversation_id) {
          const convChip = el('span', 'cospan-meta-chip cospan-mono', job.conversation_id);
          convChip.title = `Session: ${job.conversation_id}`;
          detailRec.meta.appendChild(convChip);
        }
      }

      detailRec.cancelBtn.hidden = !isRunning;
      if (isRunning) {
        const isCanceling = state.canceling.has(job.id);
        const cancelLabel = isCanceling ? tr.cancelingBtn : tr.cancelBtn;
        const nextCancelSig = `${isCanceling}:${cancelLabel}`;
        if (detailRec.cancelSig !== nextCancelSig) {
          detailRec.cancelSig = nextCancelSig;
          detailRec.cancelBtn.disabled = isCanceling;
          detailRec.cancelBtn.textContent = cancelLabel;
        }
      }

      const canInsert = Boolean(adapter && typeof adapter.prefillInput === 'function');
      const isFlowJob = job.target === 'flow';
      const contKey = `${isFlowJob ? 'trace' : 'cont'}:${job.id}`;
      const contCopied = state.copiedKeys.has(contKey);
      const contDraft = isFlowJob
        ? canInsert
          ? `/cospan-flow Inspect trace for ${job.id} `
          : `cospan flow trace ${job.id} --markdown`
        : canInsert
          ? `/cospan-${job.target || 'agy'} Continue task ${job.id}: `
          : `cospan continue --id ${job.id} --prompt "..."`;
      const contLabel = isFlowJob
        ? canInsert
          ? tr.traceInsert
          : tr.traceCopy
        : canInsert
          ? tr.continueInsert
          : tr.continueCopy;
      const doneLabel = canInsert ? tr.insertedInline : tr.copiedInline;
      detailRec.contKey = contKey;
      detailRec.contDraft = contDraft;
      const nextContSig = JSON.stringify([contCopied, contLabel, doneLabel, contDraft]);
      if (detailRec.contSig !== nextContSig) {
        detailRec.contSig = nextContSig;
        detailRec.contBtn.dataset.copied = String(contCopied);
        detailRec.contBtn.title = contDraft;
        detailRec.contBtn.textContent = '';
        if (contCopied) {
          detailRec.contBtn.append(svgNode(CHECK_INLINE_SVG), el('span', '', doneLabel));
        } else {
          detailRec.contBtn.appendChild(el('span', '', `${contLabel} ↗`));
        }
      }
    }

    function createCardRecord(jobId) {
      const card = el('article', 'cospan-task-card');
      const summary = el('button', 'cospan-task-summary');
      summary.type = 'button';

      let chevEl = createDisclosureEl(false, 'sm');
      const iconBox = el('div', 'cospan-task-icon');
      const main = el('div', 'cospan-task-main');
      const top = el('div', 'cospan-task-top');
      const roleEl = el('span', 'cospan-task-role cospan-mono');
      const pillsWrap = el('span', '');
      pillsWrap.style.display = 'inline-flex';
      pillsWrap.style.gap = '4px';
      top.append(roleEl, pillsWrap);

      const preview = el('div', 'cospan-task-query-preview');
      main.append(top, preview);

      const right = el('div', 'cospan-task-right');
      const timeEl = el('span', 'cospan-time-tag');
      let statusIcon = createPixelStatusIcon('done');
      right.append(timeEl, statusIcon);

      summary.append(chevEl, iconBox, main, right);
      card.appendChild(summary);

      summary.addEventListener('click', () => {
        if (state.expanded.has(jobId)) {
          state.expanded.delete(jobId);
          state.detailQueued.delete(jobId);
        } else {
          state.expanded.add(jobId);
          void loadDetail(jobId, false);
        }
        renderCardById(jobId);
      });

      return {
        card,
        summary,
        getChev: () => chevEl,
        setChev: (next) => {
          chevEl.replaceWith(next);
          chevEl = next;
        },
        iconBox,
        roleEl,
        pillsWrap,
        preview,
        timeEl,
        getStatusIcon: () => statusIcon,
        setStatusIcon: (next) => {
          statusIcon.replaceWith(next);
          statusIcon = next;
        },
        iconTarget: '',
        statusSig: '',
        pillsSig: '',
        detail: null,
      };
    }

    function updateCardRecord(rec, job) {
      const tr = t();
      const isRunning = job.status === 'running';
      const isExpanded = state.expanded.has(job.id);
      rec.card.dataset.running = String(isRunning);
      rec.summary.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');

      if (rec.getChev().dataset.open !== String(isExpanded)) {
        rec.setChev(createDisclosureEl(isExpanded, 'sm'));
      }

      const targetId = job.target || 'agy';
      if (rec.iconTarget !== targetId) {
        rec.iconBox.textContent = '';
        rec.iconBox.appendChild(svgNode(TARGET_PIXEL_SVGS[targetId] || TARGET_PIXEL_SVGS.agy));
        rec.iconTarget = targetId;
      }

      const modelTag =
        targetId === 'flow'
          ? String(job.model || '').trim() || 'flow'
          : shortModelLabel(job.model, job.effort);
      const nextRole = `${targetId} · ${modelTag}`;
      if (rec.roleEl.textContent !== nextRole) rec.roleEl.textContent = nextRole;

      const nextPillsSig = JSON.stringify([
        Boolean(job.caller_match),
        job.worktree_name || '',
        job.workspace_root || '',
        job.target || '',
        job.flow_stage || '',
        job.flow_id || '',
        job.flow_role || '',
        Boolean(job.readonly),
        state.lang,
      ]);
      if (rec.pillsSig !== nextPillsSig) {
        rec.pillsSig = nextPillsSig;
        rec.pillsWrap.textContent = '';
        if (job.caller_match) {
          rec.pillsWrap.appendChild(el('span', 'cospan-pill is-session', tr.thisSession));
        }
        if (job.worktree_name) {
          const wtPill = el(
            'span',
            'cospan-pill is-worktree cospan-mono',
            `wt:${job.worktree_name}`
          );
          wtPill.title = job.workspace_root || job.worktree_name;
          rec.pillsWrap.appendChild(wtPill);
        }
        if (job.target !== 'flow' && job.flow_stage) {
          const stagePill = el('span', 'cospan-pill is-flow cospan-mono', job.flow_stage);
          stagePill.title = `${job.flow_id || 'flow'}${job.flow_role ? ` · ${job.flow_role}` : ''}`;
          rec.pillsWrap.appendChild(stagePill);
        }
        if (job.readonly) {
          rec.pillsWrap.appendChild(el('span', 'cospan-pill', tr.readOnly));
        }
      }

      const nextPreview = job.prompt_preview || job.id;
      if (rec.preview.textContent !== nextPreview) rec.preview.textContent = nextPreview;

      if (isRunning && job.started_at) {
        if (rec.timeEl.className !== 'cospan-running-timer cospan-mono') {
          rec.timeEl.className = 'cospan-running-timer cospan-mono';
        }
        rec.timeEl.dataset.runningStart = job.started_at;
        const nextClock = formatClockDuration(Date.now() - Date.parse(job.started_at));
        if (rec.timeEl.textContent !== nextClock) rec.timeEl.textContent = nextClock;
      } else {
        if (rec.timeEl.className !== 'cospan-time-tag') {
          rec.timeEl.className = 'cospan-time-tag';
        }
        delete rec.timeEl.dataset.runningStart;
        const tag = formatTimeTag(job.finished_at || job.started_at, tr);
        const dur = formatClockDuration(job.elapsed_ms);
        const nextTime = tag || dur;
        if (rec.timeEl.textContent !== nextTime) rec.timeEl.textContent = nextTime;
        rec.timeEl.title = tag ? `${tag} · ${dur}` : dur;
      }

      if (rec.statusSig !== job.status) {
        rec.setStatusIcon(createPixelStatusIcon(job.status));
        rec.statusSig = job.status;
      }

      if (!isExpanded) {
        if (rec.detail) {
          rec.detail.wrap.remove();
          rec.detail = null;
        }
        return;
      }

      if (!rec.detail) {
        rec.detail = createDetailRecord(job.id);
        rec.card.appendChild(rec.detail.wrap);
      }
      updateDetailRecord(rec.detail, job);
    }

    function renderCardById(jobId) {
      const rec = cardRecords.get(jobId);
      const job = state.jobs.find((j) => j.id === jobId);
      if (rec && job) updateCardRecord(rec, job);
    }

    function renderHeaderAndCaps() {
      const tr = t();
      const canInsert = Boolean(adapter && typeof adapter.prefillInput === 'function');
      if (capChevron.dataset.open !== String(state.capExpanded)) {
        const nextChev = createDisclosureEl(state.capExpanded, 'md');
        capChevron.replaceWith(nextChev);
        capChevron = nextChev;
      }
      capToggle.setAttribute('aria-expanded', String(state.capExpanded));
      capSub.textContent = tr.capSub;
      zhOpt.dataset.active = String(state.lang === 'zh');
      enOpt.dataset.active = String(state.lang === 'en');
      capBody.hidden = !state.capExpanded;

      if (state.capExpanded) {
        const nextCapGridSig = JSON.stringify([
          state.lang,
          canInsert,
          [...state.copiedKeys].filter((k) => k.startsWith('cap:')),
        ]);
        if (capGridSig !== nextCapGridSig) {
          capGridSig = nextCapGridSig;
          capGrid.textContent = '';
          const caps = [
            { id: 'agy', cmd: '/cospan-agy' },
            { id: 'codex', cmd: '/cospan-codex' },
            { id: 'claude', cmd: '/cospan-claude' },
            { id: 'dsh', cmd: '/cospan-dsh' },
            { id: 'grok', cmd: '/cospan-grok' },
            { id: 'flow', cmd: '/cospan-flow' },
          ];
          for (const cap of caps) {
            const copyKey = `cap:${cap.id}`;
            const copied = state.copiedKeys.has(copyKey);
            const item = el('button', 'cospan-cap-item');
            item.type = 'button';
            item.dataset.copied = String(copied);
            const icon = el('div', 'cospan-cap-icon');
            icon.appendChild(svgNode(TARGET_PIXEL_SVGS[cap.id]));
            const cmdRow = el('div', 'cospan-cap-cmd cospan-mono');
            cmdRow.appendChild(el('span', '', cap.cmd));
            if (copied) {
              const doneTag = el('span', 'cospan-cap-copied');
              doneTag.append(
                svgNode(CHECK_INLINE_SVG),
                el('span', '', canInsert ? tr.insertedInline : tr.copiedInline)
              );
              cmdRow.appendChild(doneTag);
            }
            item.append(icon, cmdRow);
            item.addEventListener('click', () => void triggerDraftOrCopy(`${cap.cmd} `, copyKey));
            capGrid.appendChild(item);
          }
          capHintRow.textContent = canInsert ? tr.capHintInsert : tr.capHintCopy;
        }
      }

      sectionTitleText.textContent = tr.tasksTitle;
      const sessionMatches = state.jobs.filter((j) => j.caller_match).length;
      sessionBtnText.textContent = tr.scopeSession;
      workspaceBtnText.textContent = tr.scopeWorkspace;
      sessionCountEl.textContent = String(sessionMatches);
      workspaceCountEl.textContent = String(state.jobs.length);
      sessionBtn.dataset.active = String(state.scope === 'session');
      workspaceBtn.dataset.active = String(state.scope === 'workspace');
      sessionBtn.setAttribute('aria-selected', String(state.scope === 'session'));
      workspaceBtn.setAttribute('aria-selected', String(state.scope === 'workspace'));

      refreshBtn.dataset.refreshing = String(state.manualRefreshing);
      refreshBtn.title = tr.refreshTip;

      workspaceStrip.textContent = formatWorkspaceLabel(state.workspace);
      workspaceStrip.title = state.workspace || '';
      errorBanner.hidden = !state.error;
      errorBanner.textContent = state.error || '';
    }

    function renderEmptyState(visibleJobs) {
      if (visibleJobs.length > 0) return false;
      const tr = t();
      cardRecords.clear();
      listEl.textContent = '';
      const box = el('div', 'cospan-empty-state');
      if (state.notice) {
        box.append(
          el('div', 'cospan-empty-title', tr.waitingSessionTitle),
          el('div', 'cospan-empty-sub', state.notice)
        );
      } else if (state.scope === 'session' && state.jobs.length > 0) {
        box.append(
          el('div', 'cospan-empty-title', tr.emptySessionTitle),
          el('div', 'cospan-empty-sub', tr.emptySessionSub)
        );
        const btn = el('button', 'cospan-action-btn', tr.showWorkspaceBtn(state.jobs.length));
        btn.type = 'button';
        btn.addEventListener('click', () => applyScopeSelection('workspace', true));
        box.appendChild(btn);
      } else {
        box.append(
          el('div', 'cospan-empty-title', tr.emptyWorkspaceTitle),
          el('div', 'cospan-empty-sub', tr.emptyWorkspaceSub)
        );
      }
      listEl.appendChild(box);
      return true;
    }

    function renderAll() {
      renderHeaderAndCaps();
      const visibleJobs =
        state.scope === 'session' ? state.jobs.filter((j) => j.caller_match) : state.jobs;
      if (renderEmptyState(visibleJobs)) return;

      const emptyNode = listEl.querySelector('.cospan-empty-state');
      if (emptyNode) emptyNode.remove();

      const visibleIds = new Set(visibleJobs.map((j) => j.id));
      for (const [id, rec] of cardRecords.entries()) {
        if (!visibleIds.has(id)) {
          rec.card.remove();
          cardRecords.delete(id);
        }
      }

      let cursor = listEl.firstElementChild;
      for (const job of visibleJobs) {
        let rec = cardRecords.get(job.id);
        if (!rec) {
          rec = createCardRecord(job.id);
          cardRecords.set(job.id, rec);
        }
        updateCardRecord(rec, job);
        if (rec.card !== cursor) {
          const qTop = rec.detail ? rec.detail.queryCard.viewport.scrollTop || 0 : 0;
          const rTop = rec.detail ? rec.detail.replyCard.viewport.scrollTop || 0 : 0;
          listEl.insertBefore(rec.card, cursor);
          if (rec.detail) {
            if (qTop > 0) rec.detail.queryCard.viewport.scrollTop = qTop;
            if (rTop > 0) rec.detail.replyCard.viewport.scrollTop = rTop;
          }
        } else {
          cursor = cursor.nextElementSibling;
        }
      }
    }

    function isVisible() {
      if (state.destroyed) return false;
      if (typeof document !== 'undefined' && document.hidden) return false;
      if ('isConnected' in container && !container.isConnected) return false;
      if (
        typeof container.getClientRects === 'function' &&
        container.getClientRects().length === 0
      ) {
        return false;
      }
      return true;
    }

    function stopTimers() {
      if (state.pollTimer) {
        clearTimeout(state.pollTimer);
        state.pollTimer = null;
      }
      if (state.tickTimer) {
        clearInterval(state.tickTimer);
        state.tickTimer = null;
      }
    }

    function scheduleNextPoll() {
      if (state.pollTimer) {
        clearTimeout(state.pollTimer);
        state.pollTimer = null;
      }
      if (!isVisible()) {
        stopTimers();
        return;
      }
      const hasRunning = state.jobs.some((j) => j.status === 'running');
      state.pollTimer = setTimeout(
        () => {
          state.pollTimer = null;
          void refresh();
        },
        hasRunning ? RUNNING_POLL_MS : IDLE_POLL_MS
      );

      if (hasRunning && !state.tickTimer) {
        state.tickTimer = setInterval(() => {
          const nodes = listEl.querySelectorAll('[data-running-start]');
          for (const node of nodes) {
            const started = Date.parse(node.dataset.runningStart || '');
            if (Number.isFinite(started)) {
              node.textContent = formatClockDuration(Date.now() - started);
            }
          }
        }, TICK_MS);
      } else if (!hasRunning && state.tickTimer) {
        clearInterval(state.tickTimer);
        state.tickTimer = null;
      }
    }

    async function refresh(refreshOpts) {
      if (state.destroyed || !adapter || !adapter.fetchBoard) return;
      if (!(refreshOpts && refreshOpts.force) && !isVisible()) {
        stopTimers();
        return;
      }
      if (state.inFlight) {
        state.queuedRefresh = true;
        return;
      }
      if (state.pollTimer) {
        clearTimeout(state.pollTimer);
        state.pollTimer = null;
      }
      state.inFlight = true;
      try {
        const board = await adapter.fetchBoard({ scope: state.scope });
        if (state.destroyed) return;
        const prevStatuses = new Map(state.jobs.map((j) => [j.id, j.status]));
        state.jobs = Array.isArray(board && board.jobs) ? board.jobs : [];
        state.workspace = (board && board.workspace) || state.workspace;
        state.callerSessionId = (board && board.caller_session_id) || state.callerSessionId || null;
        state.notice = (board && board.notice) || '';
        state.error = '';

        if (state.lastAutoSessionId !== null && state.callerSessionId !== state.lastAutoSessionId) {
          state.userPinnedScope = false;
        }
        if (state.callerSessionId) state.lastAutoSessionId = state.callerSessionId;
        if (!state.userPinnedScope) {
          const hasMatch = Boolean(state.callerSessionId) && state.jobs.some((j) => j.caller_match);
          state.scope = hasMatch ? 'session' : 'workspace';
        }

        renderAll();

        for (const id of state.expanded) {
          const job = state.jobs.find((j) => j.id === id);
          if (!job) {
            state.detailQueued.delete(id);
            continue;
          }
          const prev = prevStatuses.get(id);
          if (
            !state.details.has(id) ||
            job.status === 'running' ||
            prev !== job.status ||
            state.detailQueued.has(id)
          ) {
            state.detailQueued.delete(id);
            void loadDetail(id, true);
          }
        }
      } catch (err) {
        if (!state.destroyed) {
          state.error = (err && err.message) || 'Unable to load workspace tasks.';
          renderHeaderAndCaps();
        }
      } finally {
        state.inFlight = false;
        if (!state.destroyed) {
          if (state.queuedRefresh && isVisible()) {
            state.queuedRefresh = false;
            void refresh();
          } else {
            state.queuedRefresh = false;
            renderHeaderAndCaps();
            scheduleNextPoll();
          }
        }
      }
    }

    async function handleManualRefresh() {
      if (state.destroyed || state.manualRefreshing) return;
      state.manualRefreshing = true;
      renderHeaderAndCaps();
      const minSpin = new Promise((resolve) => setTimeout(resolve, 560));
      try {
        await Promise.all([refresh({ force: true }), minSpin]);
      } finally {
        if (!state.destroyed) {
          state.manualRefreshing = false;
          renderHeaderAndCaps();
        }
      }
    }

    function onVisibilityChange() {
      if (state.destroyed) return;
      if (!isVisible()) {
        stopTimers();
      } else if (!state.pollTimer && !state.inFlight) {
        void refresh();
      }
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    let observer = null;
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        const last = entries && entries[entries.length - 1];
        if (!last) return;
        if (last.isIntersecting) onVisibilityChange();
        else stopTimers();
      });
      observer.observe(container);
    }

    const unsubscribe =
      adapter && adapter.subscribe
        ? adapter.subscribe((update) => {
            if (state.destroyed) return;
            if (update && update.workspaceLabel !== undefined) {
              state.workspace = update.workspaceLabel || '';
            }
            if (
              update &&
              update.sessionId !== undefined &&
              update.sessionId !== state.callerSessionId
            ) {
              state.callerSessionId = update.sessionId || null;
              state.userPinnedScope = false;
            }
            if (isVisible()) void refresh();
          })
        : null;

    renderAll();
    if (isVisible()) void refresh();

    return {
      refresh,
      setScope(nextScope) {
        applyScopeSelection(nextScope, true);
      },
      destroy() {
        state.destroyed = true;
        stopTimers();
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
        if (observer) observer.disconnect();
        if (typeof unsubscribe === 'function') unsubscribe();
        container.textContent = '';
      },
    };
  }

  return { mount };
})();

if (typeof globalThis !== 'undefined') {
  globalThis.CospanBoard = CospanBoard;
}
