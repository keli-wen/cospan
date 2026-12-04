/* global window, document, navigator, localStorage, IntersectionObserver, setTimeout, clearTimeout, setInterval, clearInterval */
const CospanBoard = (function () {
  const RUNNING_POLL_MS = 2000;
  const IDLE_POLL_MS = 8000;
  const TICK_MS = 1000;
  const LANG_STORAGE_KEY = 'cospan-board-lang';
  const CAP_STORAGE_KEY = 'cospan-board-cap-open';
  const MODEL_ORDER = ['agy', 'codex', 'dsh', 'claude'];
  const POPOVER_MIN_WIDTH = 288;
  const POPOVER_GAP = 6;
  const POPOVER_EDGE_PAD = 8;
  const POPOVER_EXIT_MS = 140;
  const HOVER_OPEN_MS = 90;
  const HOVER_CLOSE_MS = 160;
  const HOVER_SUPPRESS_MS = 450;
  const HOVER_PIN_CLICK_MS = 260;
  const EFFORT_RAIL_H = 26;
  const EFFORT_RAIL_HALF = EFFORT_RAIL_H / 2;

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
        '通过 cospan 向 agy / codex / claude / dsh / grok 派发任务或运行 flow 工作流时，会实时显示在这里。',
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
      modelsTitle: '模型与强度',
      modelsMenuTitle: '模型',
      modelsHint: '选择后写入 cospan 配置',
      modelsLoading: '正在探测可用模型…',
      modelsEmpty: '未发现可用模型',
      modelsError: '探测失败',
      sendLabel: '发送',
      askLabel: '提问',
      inheritLabel: '继承默认',
      inheritSub: '跟随 cospan 默认',
      effortDefaultChip: '默认',
      effortLabel: '推理等级',
      modelSaved: '已保存',
      modelSaveFailed: '保存失败',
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
        'Tasks dispatched via cospan to agy, codex, claude, dsh, grok, or flow workflows appear here.',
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
      modelsTitle: 'Models & effort',
      modelsMenuTitle: 'Models',
      modelsHint: 'Selections are saved to the cospan config',
      modelsLoading: 'Discovering available models…',
      modelsEmpty: 'No models discovered',
      modelsError: 'Discovery failed',
      sendLabel: 'Send',
      askLabel: 'Ask',
      inheritLabel: 'Inherit',
      inheritSub: 'Use cospan default',
      effortDefaultChip: 'Default',
      effortLabel: 'Reasoning level',
      modelSaved: 'Saved',
      modelSaveFailed: 'Save failed',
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
    '<path d="M2.5 7.4L5.6 10.5L11.5 3.8" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const CHEVRON_DOWN_SVG =
    '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">' +
    '<path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const MODEL_FAMILY_SVGS = {
    gemini:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<path d="M8 1.2C8.42 4.82 11.18 7.58 14.8 8C11.18 8.42 8.42 11.18 8 14.8' +
      'C7.58 11.18 4.82 8.42 1.2 8C4.82 7.58 7.58 4.82 8 1.2Z"/></svg>',
    claude:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.35" stroke-linecap="round" aria-hidden="true">' +
      '<path d="M8 1.6V5.5M8 10.5V14.4M1.6 8H5.5M10.5 8H14.4' +
      'M10.1 6.8L13.5 4.8M5.9 9.2L2.5 11.2M9.2 5.9L11.2 2.5M6.8 10.1L4.8 13.5' +
      'M6.8 5.9L4.8 2.5M9.2 10.1L11.2 13.5M5.9 6.8L2.5 4.8M10.1 9.2L13.5 11.2"/></svg>',
    openai:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9' +
      'A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097' +
      ' 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24' +
      'a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073z' +
      'M13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681' +
      'v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494z' +
      'M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0' +
      'l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646z' +
      'M2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355' +
      '-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872z' +
      'm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791' +
      'a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667z' +
      'm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897' +
      'a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66z' +
      'm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453' +
      'l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681z' +
      'm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/></svg>',
    deepseek:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<path d="M22.3 5.7c-.6-.1-1.7.1-2.8.8-.3-1.1-.8-2.2-1.6-2.8-.4-.3-.9-.1-.9.4' +
      ' 0 1.2-.5 2.7-1.7 3.6-1.4-1.3-3.5-2.2-6-2.2-4.6 0-7.8 3.1-7.8 7.4 0 3.7 2.8 6.4 7.1 6.4' +
      ' 1.6 0 3-.3 4.2-.9.8.8 1.9 1.3 3.1 1.1.4-.1.6-.6.3-.9-.6-.6-.9-1.4-.9-2.1' +
      ' 1.4-1.3 2.3-3.1 2.5-5.3 1.8-.3 3.4-1.4 4.4-2.8.4-.5.9-1.5.8-2.1-.1-.4-.3-.5-.7-.6z' +
      'M7.4 13.6c-.7 0-1.3-.6-1.3-1.3s.6-1.3 1.3-1.3 1.3.6 1.3 1.3-.6 1.3-1.3 1.3z' +
      'm5.5 2.7c-1.8.8-4.2.9-6.2.1-.4-.2-.6-.6-.4-1 .2-.4.6-.5 1-.3 1.5.6 3.5.5 4.9-.1' +
      '.4-.2.8 0 1 .4.2.3 0 .7-.3.9z"/></svg>',
    glm:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<path d="M2.6 2.8H13.4L11.7 5.3H2.6V2.8Z"/>' +
      '<path d="M13.4 5.3L6.1 13.2H2.6L9.9 5.3H13.4Z"/>' +
      '<path d="M6.6 10.7H13.4V13.2H4.9L6.6 10.7Z"/></svg>',
    hunyuan:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.75" stroke-linecap="round" aria-hidden="true">' +
      '<path d="M12.6 5.2A5.3 5.3 0 0 0 3.4 7.4C3.3 9.2 4.9 10 6.7 9.4L9.3 8.4"/>' +
      '<path d="M3.4 10.8A5.3 5.3 0 0 0 12.6 8.6C12.7 6.8 11.1 6 9.3 6.6L6.7 7.6"/></svg>',
    qwen:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.45" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M8 1.6L13.5 4.8V11.2L8 14.4L2.5 11.2V4.8L8 1.6Z"/>' +
      '<path d="M8 4.4L11.1 6.2V9.8L8 11.6L4.9 9.8V6.2L8 4.4Z"/>' +
      '<path d="M10.4 10.4L13.6 13.4" stroke-linecap="round"/></svg>',
    kimi:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<rect x="3" y="2.6" width="2.2" height="10.8" rx="0.9"/>' +
      '<path d="M6.1 8L10.7 2.8H13.3L8.5 8L13.4 13.4H10.7L6.1 8Z"/>' +
      '<circle cx="12.6" cy="3.2" r="1.25"/></svg>',
    minimax:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<rect x="2" y="6.2" width="1.8" height="5.6" rx="0.9"/>' +
      '<rect x="4.6" y="3.2" width="1.8" height="9.6" rx="0.9"/>' +
      '<rect x="7.1" y="5.4" width="1.8" height="7.4" rx="0.9"/>' +
      '<rect x="9.6" y="3.2" width="1.8" height="9.6" rx="0.9"/>' +
      '<rect x="12.2" y="6.2" width="1.8" height="5.6" rx="0.9"/></svg>',
    grok:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
      '<path d="M12.4 5.4A5.1 5.1 0 1 0 13.1 8H8.6"/>' +
      '<path d="M4.2 12.6L13.2 2.8"/></svg>',
    llama:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M4.8 11.4C2.8 11.4 1.8 9.9 1.8 8C1.8 6.1 2.9 4.6 4.7 4.6C6.4 4.6 7.5 6.4 8 8' +
      'C8.5 9.6 9.6 11.4 11.3 11.4C13.1 11.4 14.2 9.9 14.2 8C14.2 6.1 13.1 4.6 11.3 4.6' +
      'C9.6 4.6 8.5 6.4 8 8C7.5 9.6 6.4 11.4 4.8 11.4Z"/></svg>',
    mistral:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<rect x="2" y="3" width="2.4" height="2.4"/><rect x="11.6" y="3" width="2.4" height="2.4"/>' +
      '<rect x="2" y="5.6" width="4.8" height="2.4"/><rect x="9.2" y="5.6" width="4.8" height="2.4"/>' +
      '<rect x="2" y="8.2" width="12" height="2.4"/>' +
      '<rect x="2" y="10.8" width="2.4" height="2.4"/>' +
      '<rect x="6.8" y="10.8" width="2.4" height="2.4"/>' +
      '<rect x="11.6" y="10.8" width="2.4" height="2.4"/></svg>',
    doubao:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<circle cx="8" cy="4.2" r="2.2"/><circle cx="8" cy="11.8" r="2.2"/>' +
      '<circle cx="4.2" cy="8" r="2.2"/><circle cx="11.8" cy="8" r="2.2"/></svg>',
    inherit:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.4" aria-hidden="true">' +
      '<circle cx="8" cy="8" r="4.8" stroke-dasharray="2.4 2.1"/></svg>',
  };

  function modelFamilyFor(targetId, modelId, modelLabel) {
    const rawId = String(modelId || '').toLowerCase();
    if (!rawId || rawId === 'inherit') return 'inherit';
    const text = `${rawId} ${String(modelLabel || '').toLowerCase()}`;
    if (/(claude|anthropic|opus|sonnet|haiku|fable)/u.test(text)) return 'claude';
    if (/(gemini|orchestrator|gemma)/u.test(text)) return 'gemini';
    if (/(deepseek|(?:^|[/\-_\s])ds[_.-]?(?:v|r|\d))/u.test(text)) return 'deepseek';
    if (/(zglm|chatglm|zhipu|(?:^|[/\-_\s])glm\b|glm[_.0-9-])/u.test(text)) return 'glm';
    if (/(hunyuan|(?:^|[/\-_\s])hy\d)/u.test(text)) return 'hunyuan';
    if (/(gpt|openai|chatgpt|codex|(?:^|[/\-_\s])o[1-9](?:$|[.\s-]))/u.test(text)) return 'openai';
    if (/(qwen|qwq)/u.test(text)) return 'qwen';
    if (/(kimi|moonshot)/u.test(text)) return 'kimi';
    if (/(minimax|abab)/u.test(text)) return 'minimax';
    if (/(grok|(?:^|[/\-_\s])xai\b)/u.test(text)) return 'grok';
    if (/(llama|meta-llama)/u.test(text)) return 'llama';
    if (/(mistral|codestral|devstral|mixtral)/u.test(text)) return 'mistral';
    if (/(doubao|bytedance|(?:^|[/\-_\s])seed[_.0-9-])/u.test(text)) return 'doubao';
    if (targetId === 'claude') return 'claude';
    if (targetId === 'codex') return 'openai';
    if (targetId === 'dsh') return 'deepseek';
    return 'gemini';
  }

  function createDisclosureEl(open, size) {
    const px = size === 'sm' ? 14 : 16;
    const span = el('span', 'cospan-disclosure');
    span.dataset.open = String(Boolean(open));
    span.dataset.size = size || 'md';
    span.setAttribute('aria-hidden', 'true');
    span.appendChild(
      svgNode(
        `<svg width="${px}" height="${px}" viewBox="0 0 16 16" shape-rendering="crispEdges">` +
          '<rect class="cospan-disclosure-dot" x="2" y="7" width="2" height="2"/>' +
          '<g fill="currentColor">' +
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

  function focusSafe(node) {
    if (node && typeof node.focus === 'function') node.focus();
  }

  function setStyleProp(node, prop, val) {
    if (!node || !node.style) return;
    if (typeof node.style.setProperty === 'function') node.style.setProperty(prop, val);
    else node.style[prop] = val;
  }

  function effortFillRatio(idx, count, isInherit) {
    if (isInherit || count <= 0) return 0;
    if (count === 1) return 1;
    const clamped = Math.min(Math.max(0, idx), count - 1);
    return Number((clamped / (count - 1)).toFixed(4));
  }

  function formatEffortLabel(effort) {
    const raw = String(effort || '').trim();
    if (!raw) return '';
    if (raw.toLowerCase() === 'xhigh') return 'Extra High';
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  function formatPickerModelLabel(model) {
    const id = String((model && model.id) || '').trim();
    const label = String((model && model.label) || '').trim();
    if (label && label !== id) return label;
    if (id.includes('/')) {
      const parts = id.split('/').filter(Boolean);
      if (parts.length > 1) return parts[parts.length - 1];
    }
    return id;
  }

  function formatWorkspaceLabel(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'Active workspace';
    const sep = s.includes('\\') && !s.includes('/') ? '\\' : '/';
    const parts = s
      .replace(/[/\\]+$/u, '')
      .split(/[/\\]/u)
      .filter(Boolean);
    if (parts.length <= 2) return s;
    return `…${sep}${parts.slice(-2).join(sep)}`;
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
      models: null,
      modelsLoading: false,
      modelsError: '',
      modelsExpanded: false,
      modelsNotice: '',
      modelsNoticeTone: '',
      openMenuKey: null,
      modelsRenderRev: 0,
      lastSavedTarget: '',
      lastSavedSeq: 0,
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

    const capCollapse = el('div', 'cospan-collapse');
    capCollapse.dataset.open = String(state.capExpanded);
    capCollapse.setAttribute('aria-hidden', String(!state.capExpanded));
    const capCollapseInner = el('div', 'cospan-collapse-inner');
    const capBody = el('div', 'cospan-cap-body');
    const capGrid = el('div', 'cospan-cap-grid');
    const capHintRow = el('div', 'cospan-cap-hint');
    capBody.append(capGrid, capHintRow);
    capCollapseInner.appendChild(capBody);
    capCollapse.appendChild(capCollapseInner);
    capCard.append(capHeader, capCollapse);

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
      if (!state.capExpanded && state.openMenuKey) {
        clearMenuTimers();
        effortDragging = false;
        state.openMenuKey = null;
        openMenuSource = null;
        renderedMenuKey = null;
        removePopover(true);
        syncModelMenuListeners();
      }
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
        rec.getChev().dataset.open = String(isExpanded);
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

    let modelSection = null;
    let modelToggle = null;
    let modelChevron = null;
    let modelTitle = null;
    let modelCollapse = null;
    let modelBody = null;
    let modelNotice = null;
    let lastModelsSig = '';
    let pendingModelFocus = null;
    let deferredFocusEl = null;
    let openTriggerEl = null;
    let openPopoverEl = null;
    let openMenuSource = null;
    let renderedMenuKey = null;
    let openMenuOpenedAt = 0;
    let hoverOpenTimer = null;
    let hoverCloseTimer = null;
    let hoverSuppressUntil = 0;
    let effortDragging = false;
    let menuListenersAttached = false;
    const exitingPopovers = new Set();
    const confirmedModelDefaults = new Map();
    const modelSaveSeq = new Map();

    function canAnimateDom() {
      return Boolean(
        typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      );
    }

    function removeNodeSafe(node) {
      if (!node) return;
      if (typeof node.remove === 'function') node.remove();
      else if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
        node.parentNode.removeChild(node);
      }
    }

    function flushExitingPopovers() {
      for (const entry of exitingPopovers) {
        clearTimeout(entry.timer);
        removeNodeSafe(entry.node);
      }
      exitingPopovers.clear();
    }

    function cancelHoverOpen() {
      if (hoverOpenTimer) {
        clearTimeout(hoverOpenTimer);
        hoverOpenTimer = null;
      }
    }

    function cancelHoverClose() {
      if (hoverCloseTimer) {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
    }

    function clearMenuTimers() {
      cancelHoverOpen();
      cancelHoverClose();
    }

    function scheduleHoverClose() {
      cancelHoverClose();
      if (state.destroyed || !state.openMenuKey || effortDragging) return;
      if (openMenuSource !== 'hover') return;
      hoverCloseTimer = setTimeout(() => {
        hoverCloseTimer = null;
        if (state.destroyed || !state.openMenuKey || effortDragging) return;
        if (openMenuSource === 'hover') closeModelMenu(false);
      }, HOVER_CLOSE_MS);
    }

    function bumpModelsRev() {
      state.modelsRenderRev += 1;
    }

    function canPortalPopover(trigger) {
      return Boolean(
        typeof document !== 'undefined' &&
        document.body &&
        typeof document.body.appendChild === 'function' &&
        trigger &&
        typeof trigger.getBoundingClientRect === 'function'
      );
    }

    function positionPopover(popover, trigger) {
      if (!popover || !trigger || typeof trigger.getBoundingClientRect !== 'function') return;
      const rect = trigger.getBoundingClientRect();
      const win = typeof window !== 'undefined' ? window : null;
      const docEl = typeof document !== 'undefined' ? document.documentElement : null;
      const vw =
        (win && Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 0) ||
        (docEl && Number.isFinite(docEl.clientWidth) && docEl.clientWidth > 0
          ? docEl.clientWidth
          : 0);
      const vh =
        (win && Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 0) ||
        (docEl && Number.isFinite(docEl.clientHeight) && docEl.clientHeight > 0
          ? docEl.clientHeight
          : 0);

      const triggerW = Number.isFinite(rect.width) ? rect.width : 0;
      const desiredW = Math.max(triggerW, POPOVER_MIN_WIDTH);
      const maxW = vw > POPOVER_EDGE_PAD * 2 ? vw - POPOVER_EDGE_PAD * 2 : 0;
      const width = maxW > 0 ? Math.min(desiredW, maxW) : desiredW;

      let left = Number.isFinite(rect.left) ? rect.left : POPOVER_EDGE_PAD;
      if (vw > 0) {
        if (left + width > vw - POPOVER_EDGE_PAD) left = vw - POPOVER_EDGE_PAD - width;
        if (left < POPOVER_EDGE_PAD) left = POPOVER_EDGE_PAD;
      }

      const topBelow = (Number.isFinite(rect.bottom) ? rect.bottom : 0) + POPOVER_GAP;
      const availBelow = vh > 0 ? vh - topBelow - POPOVER_EDGE_PAD : 0;
      const availAbove =
        vh > 0 ? (Number.isFinite(rect.top) ? rect.top : 0) - POPOVER_GAP - POPOVER_EDGE_PAD : 0;
      const flipAbove = vh > 0 && availBelow < 180 && availAbove > availBelow;

      popover.style.position = 'fixed';
      popover.style.width = `${Math.round(width)}px`;
      popover.style.left = `${Math.round(left)}px`;
      popover.dataset.placement = flipAbove ? 'top' : 'bottom';
      if (flipAbove) {
        popover.style.top = '';
        popover.style.bottom = `${Math.round(vh - rect.top + POPOVER_GAP)}px`;
        popover.style.maxHeight = `${Math.max(120, Math.round(availAbove))}px`;
      } else {
        popover.style.bottom = '';
        popover.style.top = `${Math.round(topBelow)}px`;
        popover.style.maxHeight = vh > 0 ? `${Math.max(120, Math.round(availBelow))}px` : '';
      }
    }

    function removePopover(animate) {
      if (openPopoverEl) {
        const node = openPopoverEl;
        openPopoverEl = null;
        if (animate && node.dataset && node.dataset.portal === 'true' && canAnimateDom()) {
          node.dataset.state = 'closing';
          const entry = { node, timer: null };
          entry.timer = setTimeout(() => {
            exitingPopovers.delete(entry);
            removeNodeSafe(node);
          }, POPOVER_EXIT_MS);
          exitingPopovers.add(entry);
        } else {
          removeNodeSafe(node);
        }
      }
      openTriggerEl = null;
    }

    function openModelMenu(menuKey, source, focusSpec) {
      clearMenuTimers();
      flushExitingPopovers();
      effortDragging = false;
      state.openMenuKey = menuKey;
      openMenuSource = source;
      openMenuOpenedAt = Date.now();
      if (focusSpec) pendingModelFocus = focusSpec;
      syncModelMenuListeners();
      bumpModelsRev();
      renderModels();
    }

    function closeModelMenu(restoreFocus) {
      clearMenuTimers();
      effortDragging = false;
      hoverSuppressUntil = Date.now() + HOVER_SUPPRESS_MS;
      const prevKey = state.openMenuKey;
      renderedMenuKey = null;
      if (!prevKey) {
        removePopover(false);
        syncModelMenuListeners();
        return;
      }
      state.openMenuKey = null;
      openMenuSource = null;
      removePopover(true);
      syncModelMenuListeners();
      if (restoreFocus) pendingModelFocus = { kind: 'trigger', key: prevKey };
      bumpModelsRev();
      renderModels();
    }

    function onModelMenuKeyDown(ev) {
      if (state.destroyed || !state.openMenuKey) return;
      if (ev && ev.key === 'Escape') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        closeModelMenu(true);
      }
    }

    function onModelMenuPointerDown(ev) {
      if (state.destroyed || !state.openMenuKey) return;
      const target = ev && ev.target;
      const insideTrigger =
        openTriggerEl &&
        target &&
        typeof openTriggerEl.contains === 'function' &&
        openTriggerEl.contains(target);
      const insidePopover =
        openPopoverEl &&
        target &&
        typeof openPopoverEl.contains === 'function' &&
        openPopoverEl.contains(target);
      if (insideTrigger || insidePopover) return;
      closeModelMenu(false);
    }

    function onModelMenuPointerMove(ev) {
      if (state.destroyed || !state.openMenuKey || effortDragging) return;
      if (openMenuSource !== 'hover') return;
      const target = ev && ev.target;
      const insideTrigger =
        openTriggerEl &&
        target &&
        typeof openTriggerEl.contains === 'function' &&
        openTriggerEl.contains(target);
      const insidePopover =
        openPopoverEl &&
        target &&
        typeof openPopoverEl.contains === 'function' &&
        openPopoverEl.contains(target);
      if (insideTrigger || insidePopover) {
        cancelHoverClose();
      } else if (!hoverCloseTimer) {
        scheduleHoverClose();
      }
    }

    function onModelMenuWindowBlur() {
      if (state.destroyed || !state.openMenuKey || effortDragging) return;
      closeModelMenu(false);
    }

    function onModelMenuReposition() {
      if (state.destroyed || !state.openMenuKey || !openPopoverEl || !openTriggerEl) return;
      if (
        typeof scrollEl.getBoundingClientRect === 'function' &&
        typeof openTriggerEl.getBoundingClientRect === 'function'
      ) {
        const scRect = scrollEl.getBoundingClientRect();
        const trRect = openTriggerEl.getBoundingClientRect();
        if (
          Number.isFinite(scRect.height) &&
          scRect.height > 0 &&
          (trRect.bottom < scRect.top || trRect.top > scRect.bottom)
        ) {
          closeModelMenu(false);
          return;
        }
      }
      if (openPopoverEl.dataset.portal === 'true') {
        positionPopover(openPopoverEl, openTriggerEl);
      }
    }

    function syncModelMenuListeners() {
      if (typeof document === 'undefined') return;
      const shouldAttach = Boolean(state.openMenuKey && !state.destroyed);
      if (shouldAttach && !menuListenersAttached) {
        if (typeof document.addEventListener === 'function') {
          document.addEventListener('keydown', onModelMenuKeyDown, true);
          document.addEventListener('pointerdown', onModelMenuPointerDown, true);
          document.addEventListener('pointermove', onModelMenuPointerMove, { passive: true });
          if (
            document.documentElement &&
            typeof document.documentElement.addEventListener === 'function'
          ) {
            document.documentElement.addEventListener('mouseleave', scheduleHoverClose);
          }
          if (typeof scrollEl.addEventListener === 'function') {
            scrollEl.addEventListener('scroll', onModelMenuReposition);
          }
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', onModelMenuReposition);
            window.addEventListener('blur', onModelMenuWindowBlur);
          }
          menuListenersAttached = true;
        }
      } else if (!shouldAttach && menuListenersAttached) {
        if (typeof document.removeEventListener === 'function') {
          document.removeEventListener('keydown', onModelMenuKeyDown, true);
          document.removeEventListener('pointerdown', onModelMenuPointerDown, true);
          document.removeEventListener('pointermove', onModelMenuPointerMove);
        }
        if (
          document.documentElement &&
          typeof document.documentElement.removeEventListener === 'function'
        ) {
          document.documentElement.removeEventListener('mouseleave', scheduleHoverClose);
        }
        if (typeof scrollEl.removeEventListener === 'function') {
          scrollEl.removeEventListener('scroll', onModelMenuReposition);
        }
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('resize', onModelMenuReposition);
          window.removeEventListener('blur', onModelMenuWindowBlur);
        }
        menuListenersAttached = false;
      }
    }

    function seedConfirmedDefaults(defaults) {
      confirmedModelDefaults.clear();
      const map = defaults || {};
      for (const targetId of Object.keys(map)) {
        const entry = map[targetId];
        if (!entry || typeof entry !== 'object') continue;
        for (const key of ['model', 'effort', 'askModel', 'askEffort']) {
          if (Object.prototype.hasOwnProperty.call(entry, key)) {
            confirmedModelDefaults.set(`${targetId}:${key}`, { has: true, value: entry[key] });
          }
        }
      }
    }

    function ensureModelSection() {
      if (modelSection) return;
      modelSection = el('div', 'cospan-model-section');
      const header = el('div', 'cospan-model-header');
      modelToggle = el('button', 'cospan-model-toggle');
      modelToggle.type = 'button';
      modelChevron = createDisclosureEl(false, 'sm');
      modelTitle = el('span', 'cospan-model-title');
      modelToggle.append(modelChevron, modelTitle);
      header.appendChild(modelToggle);
      modelCollapse = el('div', 'cospan-collapse');
      modelCollapse.dataset.open = 'false';
      modelCollapse.setAttribute('aria-hidden', 'true');
      const modelCollapseInner = el('div', 'cospan-collapse-inner');
      modelBody = el('div', 'cospan-model-body');
      modelCollapseInner.appendChild(modelBody);
      modelCollapse.appendChild(modelCollapseInner);
      modelNotice = el('div', 'cospan-model-notice');
      modelNotice.hidden = true;
      modelSection.append(header, modelCollapse, modelNotice);
      capBody.appendChild(modelSection);
      modelToggle.addEventListener('click', () => {
        state.modelsExpanded = !state.modelsExpanded;
        if (!state.modelsExpanded && state.openMenuKey) {
          clearMenuTimers();
          effortDragging = false;
          state.openMenuKey = null;
          openMenuSource = null;
          renderedMenuKey = null;
          removePopover(true);
          syncModelMenuListeners();
        }
        if (state.modelsExpanded && !state.models && !state.modelsLoading) {
          void loadModels(false);
        }
        bumpModelsRev();
        renderModels();
      });
    }

    async function loadModels(refresh) {
      if (!adapter || typeof adapter.listModels !== 'function') return;
      state.modelsLoading = true;
      state.modelsError = '';
      bumpModelsRev();
      renderModels();
      try {
        const res = await adapter.listModels({ refresh });
        if (!res || res.ok === false) {
          throw new Error((res && (res.error || res.message)) || 'request failed');
        }
        const defaults = res.defaults || {};
        state.models = { targets: res.targets || {}, defaults };
        seedConfirmedDefaults(defaults);
      } catch (err) {
        state.modelsError = `${t().modelsError}: ${err.message}`;
      } finally {
        state.modelsLoading = false;
        bumpModelsRev();
        renderModels();
      }
    }

    async function saveModelDefault(targetId, key, value) {
      if (!adapter || typeof adapter.saveConfig !== 'function') return;
      const fieldKey = `${targetId}:${key}`;
      const seq = (modelSaveSeq.get(fieldKey) || 0) + 1;
      modelSaveSeq.set(fieldKey, seq);

      if (!confirmedModelDefaults.has(fieldKey)) {
        const existing =
          (state.models && state.models.defaults && state.models.defaults[targetId]) || {};
        const hasExisting = Object.prototype.hasOwnProperty.call(existing, key);
        confirmedModelDefaults.set(fieldKey, {
          has: hasExisting,
          value: hasExisting ? existing[key] : undefined,
        });
      }
      const fallback = confirmedModelDefaults.get(fieldKey);

      // Optimistic update before persisting
      if (state.models) {
        const defaults = state.models.defaults || {};
        defaults[targetId] = { ...(defaults[targetId] || {}), [key]: value };
        state.models.defaults = defaults;
      }
      if (state.modelsNoticeTone === 'error') {
        state.modelsNotice = '';
        state.modelsNoticeTone = '';
      }
      bumpModelsRev();
      renderModels();

      try {
        const res = await adapter.saveConfig({ target: targetId, key, value });
        if (state.destroyed || modelSaveSeq.get(fieldKey) !== seq) return;
        if (!res || res.ok === false) {
          throw new Error((res && (res.error || res.message)) || 'request failed');
        }
        confirmedModelDefaults.set(fieldKey, { has: true, value });
        state.modelsNotice = t().modelSaved;
        state.modelsNoticeTone = 'ok';
        state.lastSavedTarget = targetId;
        state.lastSavedSeq += 1;
      } catch (err) {
        if (state.destroyed || modelSaveSeq.get(fieldKey) !== seq) return;
        if (state.models && state.models.defaults) {
          const rolled = { ...(state.models.defaults[targetId] || {}) };
          if (fallback && fallback.has) rolled[key] = fallback.value;
          else delete rolled[key];
          state.models.defaults = { ...state.models.defaults, [targetId]: rolled };
        }
        state.modelsNotice = `${t().modelSaveFailed}: ${err.message}`;
        state.modelsNoticeTone = 'error';
        state.lastSavedTarget = '';
      }
      bumpModelsRev();
      renderModels();
    }

    function buildModelListbox(
      targetId,
      choices,
      effectiveModel,
      effortMeta,
      menuKey,
      listboxId,
      ariaLabel,
      onSelect
    ) {
      const listbox = el('div', 'cospan-model-listbox');
      listbox.id = listboxId;
      listbox.setAttribute('role', 'listbox');
      listbox.setAttribute('aria-label', ariaLabel);

      let selectedEffortEl = null;
      const optionEls = [];
      choices.forEach((choice, idx) => {
        const isSelected = choice.value === effectiveModel;
        const family = choice.isInherit
          ? 'inherit'
          : modelFamilyFor(targetId, choice.value, choice.primaryLabel);
        const opt = el('button', 'cospan-model-option');
        opt.type = 'button';
        opt.setAttribute('role', 'option');
        opt.setAttribute('aria-selected', String(isSelected));
        opt.dataset.value = choice.value;
        opt.title = choice.fullTitle;

        const iconBox = el('span', 'cospan-model-option-icon');
        iconBox.dataset.family = family;
        iconBox.setAttribute('aria-hidden', 'true');
        iconBox.appendChild(svgNode(MODEL_FAMILY_SVGS[family] || MODEL_FAMILY_SVGS.gemini));
        opt.appendChild(iconBox);

        const lineWrap = el('span', 'cospan-model-option-line');
        lineWrap.appendChild(el('span', 'cospan-model-option-main', choice.primaryLabel));
        if (choice.isInherit) {
          lineWrap.appendChild(el('span', 'cospan-model-option-sub', choice.secondaryLabel));
        } else if (isSelected && effortMeta && effortMeta.hasEfforts) {
          const effortSpan = el(
            'span',
            'cospan-model-option-effort',
            effortMeta.isEffortInherit ? '' : formatEffortLabel(effortMeta.effectiveEffort)
          );
          effortSpan.dataset.inherit = String(effortMeta.isEffortInherit);
          lineWrap.appendChild(effortSpan);
          selectedEffortEl = effortSpan;
        }
        opt.appendChild(lineWrap);

        if (isSelected) {
          const check = el('span', 'cospan-model-option-check');
          check.setAttribute('aria-hidden', 'true');
          check.appendChild(svgNode(CHECK_INLINE_SVG));
          opt.appendChild(check);
        }

        opt.addEventListener('click', () => {
          onSelect(choice.value);
        });
        opt.addEventListener('keydown', (ev) => {
          if (!ev) return;
          const move = (nextIdx) => {
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            focusSafe(optionEls[nextIdx]);
          };
          if (ev.key === 'ArrowDown') move((idx + 1) % optionEls.length);
          else if (ev.key === 'ArrowUp') move((idx - 1 + optionEls.length) % optionEls.length);
          else if (ev.key === 'Home') move(0);
          else if (ev.key === 'End') move(optionEls.length - 1);
          else if (ev.key === 'Escape') {
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
            closeModelMenu(true);
          } else if (ev.key === 'Tab') {
            closeModelMenu(false);
          }
        });

        optionEls.push(opt);
        listbox.appendChild(opt);
      });

      if (
        pendingModelFocus &&
        pendingModelFocus.kind === 'option' &&
        pendingModelFocus.key === menuKey
      ) {
        const targetIdx =
          pendingModelFocus.index >= 0 && pendingModelFocus.index < optionEls.length
            ? pendingModelFocus.index
            : Math.max(
                0,
                choices.findIndex((c) => c.value === effectiveModel)
              );
        deferredFocusEl = optionEls[targetIdx] || null;
      }

      return { listbox, selectedEffortEl };
    }

    function buildEffortControl(
      tr,
      targetId,
      kind,
      kindLabel,
      efforts,
      currentEffort,
      triggerEffortEl,
      selectedEffortEl
    ) {
      const isAsk = kind === 'ask';
      const effortKey = `${targetId}:${kind}`;
      const effectiveEffort =
        currentEffort !== 'inherit' && efforts.includes(currentEffort) ? currentEffort : 'inherit';
      const isInherit = effectiveEffort === 'inherit';

      const effortBox = el('div', 'cospan-effort-select');
      effortBox.setAttribute('role', 'group');
      effortBox.setAttribute('aria-label', `${targetId} ${kindLabel} effort`);
      effortBox.dataset.inherit = String(isInherit);
      effortBox.dataset.selected = String(!isInherit);

      const activeIdx = isInherit ? 0 : Math.max(0, efforts.indexOf(effectiveEffort));
      const maxIdx = Math.max(0, efforts.length - 1);

      const head = el('div', 'cospan-effort-head');
      const labelEl = el('span', 'cospan-effort-label', tr.effortLabel);

      const valueEl = el(
        'span',
        'cospan-effort-value',
        isInherit ? tr.effortDefaultChip : formatEffortLabel(effectiveEffort)
      );
      valueEl.dataset.inherit = String(isInherit);
      valueEl.setAttribute('aria-hidden', 'true');

      const chip = el('button', 'cospan-effort-chip', tr.effortDefaultChip);
      chip.type = 'button';
      chip.title = tr.inheritLabel;
      chip.dataset.active = String(isInherit);
      chip.setAttribute('aria-pressed', String(isInherit));
      chip.setAttribute('aria-label', `${targetId} ${kindLabel} effort: ${tr.inheritLabel}`);

      const headRight = el('span', 'cospan-effort-head-right');
      headRight.append(chip, valueEl);
      head.append(labelEl, headRight);

      const track = el('div', 'cospan-effort-track');
      track.dataset.inherit = String(isInherit);

      const rail = el('div', 'cospan-effort-rail');
      rail.setAttribute('aria-hidden', 'true');
      const fill = el('div', 'cospan-effort-fill');
      rail.appendChild(fill);
      const tickEls = [];
      if (efforts.length > 1) {
        const ticks = el('div', 'cospan-effort-ticks');
        for (let i = 0; i < efforts.length; i += 1) {
          const tick = el('span', 'cospan-effort-tick');
          const tickRatio = effortFillRatio(i, efforts.length, false);
          setStyleProp(
            tick,
            'left',
            `calc(${EFFORT_RAIL_HALF}px + ${tickRatio} * (100% - ${EFFORT_RAIL_H}px))`
          );
          tickEls.push(tick);
          ticks.appendChild(tick);
        }
        rail.appendChild(ticks);
      }

      const slider = el('input', 'cospan-effort-slider');
      slider.type = 'range';
      slider.min = '0';
      slider.max = String(maxIdx);
      slider.step = '1';
      slider.value = String(activeIdx);
      slider.setAttribute('aria-label', `${targetId} ${kindLabel} effort`);
      slider.setAttribute('aria-valuemin', '0');
      slider.setAttribute('aria-valuemax', String(maxIdx));

      const thumb = el('span', 'cospan-effort-thumb');
      thumb.setAttribute('aria-hidden', 'true');

      const applyEffortRatio = (ratio) => {
        const pct = `${Number((ratio * 100).toFixed(2))}%`;
        setStyleProp(track, '--cospan-effort-ratio', String(ratio));
        setStyleProp(track, '--cospan-effort-pct', pct);
        setStyleProp(slider, '--cospan-effort-pct', pct);
      };

      const syncEffortVisual = (idx, inheritState) => {
        const level = efforts[idx];
        const ratio = effortFillRatio(idx, efforts.length, inheritState);
        const isApex = !inheritState && efforts.length > 1 && idx === efforts.length - 1;
        const display = inheritState ? tr.effortDefaultChip : formatEffortLabel(level);
        effortBox.dataset.inherit = String(inheritState);
        effortBox.dataset.selected = String(!inheritState);
        effortBox.dataset.apex = String(isApex);
        track.dataset.inherit = String(inheritState);
        track.dataset.apex = String(isApex);
        applyEffortRatio(ratio);
        slider.dataset.inherit = String(inheritState);
        slider.title = inheritState ? tr.inheritLabel : display;
        slider.setAttribute('aria-valuenow', String(idx));
        slider.setAttribute('aria-valuetext', inheritState ? tr.inheritLabel : level);
        chip.dataset.active = String(inheritState);
        chip.setAttribute('aria-pressed', String(inheritState));
        valueEl.textContent = display;
        valueEl.dataset.inherit = String(inheritState);
        for (let i = 0; i < tickEls.length; i += 1) {
          tickEls[i].dataset.filled = String(!inheritState && i <= idx);
        }
        if (triggerEffortEl) {
          triggerEffortEl.textContent = display;
          triggerEffortEl.dataset.inherit = String(inheritState);
        }
        if (selectedEffortEl) {
          selectedEffortEl.textContent = inheritState ? '' : display;
          selectedEffortEl.dataset.inherit = String(inheritState);
        }
      };

      syncEffortVisual(activeIdx, isInherit);
      track.append(rail, slider, thumb);

      const readSliderLevel = () => {
        const raw = Number(slider.value);
        const idx = Math.min(Math.max(0, Number.isFinite(raw) ? raw : 0), maxIdx);
        return { idx, level: efforts[idx] };
      };

      const onEscape = (ev) => {
        if (ev && ev.key === 'Escape') {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
          closeModelMenu(true);
        }
      };

      let pendingInheritPick = false;

      chip.addEventListener('click', () => {
        pendingModelFocus = { kind: 'effort-chip', key: effortKey };
        if (currentEffort !== 'inherit') {
          void saveModelDefault(targetId, isAsk ? 'askEffort' : 'effort', 'inherit');
        } else if (slider.dataset.inherit !== 'true') {
          bumpModelsRev();
          renderModels();
        }
      });
      chip.addEventListener('keydown', onEscape);

      let dragging = false;

      // Follow the pointer pixel by pixel while the range only knows whole levels; the release snaps.
      const previewDrag = (ev) => {
        if (!dragging || typeof track.getBoundingClientRect !== 'function') return;
        const rect = track.getBoundingClientRect();
        const span = rect.width - EFFORT_RAIL_H;
        if (!(span > 0)) return;
        const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left - EFFORT_RAIL_HALF) / span));
        syncEffortVisual(Math.round(ratio * maxIdx), false);
        applyEffortRatio(ratio);
      };

      slider.addEventListener('input', () => {
        if (dragging) return;
        const { idx } = readSliderLevel();
        syncEffortVisual(idx, false);
      });

      slider.addEventListener('change', () => {
        pendingInheritPick = false;
        const { level } = readSliderLevel();
        if (level === effectiveEffort) return;
        pendingModelFocus = { kind: 'effort-slider', key: effortKey };
        void saveModelDefault(targetId, isAsk ? 'askEffort' : 'effort', level);
      });
      slider.addEventListener('keydown', onEscape);

      // A native range fires nothing when the value does not move, so an inherit slider parked at 0
      // would swallow the click that picks the first level.
      slider.addEventListener('pointerdown', (ev) => {
        dragging = true;
        effortDragging = true;
        cancelHoverClose();
        track.dataset.dragging = 'true';
        pendingInheritPick = slider.dataset.inherit === 'true';
        previewDrag(ev);
      });
      slider.addEventListener('pointermove', previewDrag);
      slider.addEventListener('pointercancel', () => {
        dragging = false;
        effortDragging = false;
        track.dataset.dragging = 'false';
      });
      slider.addEventListener('pointerup', (ev) => {
        dragging = false;
        effortDragging = false;
        track.dataset.dragging = 'false';
        const { idx, level } = readSliderLevel();
        syncEffortVisual(idx, false);
        if (
          openMenuSource === 'hover' &&
          openPopoverEl &&
          typeof openPopoverEl.getBoundingClientRect === 'function' &&
          ev &&
          Number.isFinite(ev.clientX) &&
          Number.isFinite(ev.clientY)
        ) {
          const popRect = openPopoverEl.getBoundingClientRect();
          if (
            ev.clientX < popRect.left ||
            ev.clientX > popRect.right ||
            ev.clientY < popRect.top ||
            ev.clientY > popRect.bottom
          ) {
            scheduleHoverClose();
          }
        }
        if (!pendingInheritPick) return;
        pendingInheritPick = false;
        pendingModelFocus = { kind: 'effort-slider', key: effortKey };
        void saveModelDefault(targetId, isAsk ? 'askEffort' : 'effort', level);
      });

      effortBox.append(head, track);

      if (pendingModelFocus && pendingModelFocus.key === effortKey) {
        if (pendingModelFocus.kind === 'effort-chip') deferredFocusEl = chip;
        else if (pendingModelFocus.kind === 'effort-slider') deferredFocusEl = slider;
      }

      return effortBox;
    }

    function buildModelLine(tr, targetId, kind, models, targetDefaults) {
      const isAsk = kind === 'ask';
      const kindLabel = isAsk ? tr.askLabel : tr.sendLabel;
      const menuKey = `${targetId}:${kind}`;
      const listboxId = `cospan-model-listbox-${targetId}-${kind}`;
      const line = el('div', 'cospan-model-line');
      line.appendChild(el('span', 'cospan-model-kind', kindLabel));

      const choices = [
        {
          value: 'inherit',
          isInherit: true,
          shortLabel: tr.inheritLabel,
          primaryLabel: tr.effortDefaultChip,
          secondaryLabel: tr.inheritSub,
          fullTitle: `${tr.effortDefaultChip} · ${tr.inheritSub}`,
          efforts: [],
        },
        ...models.map((model) => {
          const shortLabel = formatPickerModelLabel(model);
          const secondaryLabel =
            model.label && model.label !== model.id && model.label !== shortLabel
              ? `${model.id} · ${model.label}`
              : model.id;
          const fullTitle =
            model.label && model.label !== model.id ? `${model.id} · ${model.label}` : model.id;
          return {
            value: model.id,
            isInherit: false,
            shortLabel,
            primaryLabel: shortLabel,
            secondaryLabel,
            fullTitle,
            efforts: model.efforts || [],
          };
        }),
      ];

      const currentModel = (isAsk ? targetDefaults.askModel : targetDefaults.model) || 'inherit';
      const currentEffort = (isAsk ? targetDefaults.askEffort : targetDefaults.effort) || 'inherit';
      const chosen = choices.find((choice) => choice.value === currentModel) || choices[0];
      const effectiveModel = chosen.value;
      const efforts = chosen.efforts || [];
      const hasEfforts = efforts.length > 0;
      const effectiveEffort =
        hasEfforts && currentEffort !== 'inherit' && efforts.includes(currentEffort)
          ? currentEffort
          : 'inherit';
      const isEffortInherit = effectiveEffort === 'inherit';
      const isSelected = effectiveModel !== 'inherit';
      const isOpen = state.openMenuKey === menuKey;

      const modelWrap = el('div', 'cospan-select-wrap is-model');
      modelWrap.dataset.selected = String(isSelected);
      modelWrap.dataset.open = String(isOpen);

      const trigger = el('button', 'cospan-model-select');
      trigger.type = 'button';
      trigger.dataset.value = effectiveModel;
      trigger.dataset.selected = String(isSelected);
      trigger.title =
        isSelected && hasEfforts
          ? `${chosen.fullTitle} · ${isEffortInherit ? tr.effortDefaultChip : formatEffortLabel(effectiveEffort)}`
          : chosen.fullTitle;
      trigger.setAttribute('aria-label', `${targetId} ${kindLabel}`);
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', String(isOpen));
      trigger.setAttribute('aria-controls', listboxId);

      const chosenFamily = isSelected
        ? modelFamilyFor(targetId, effectiveModel, chosen.shortLabel)
        : 'inherit';
      const iconSpan = el('span', 'cospan-model-select-icon');
      iconSpan.dataset.family = chosenFamily;
      iconSpan.setAttribute('aria-hidden', 'true');
      iconSpan.appendChild(svgNode(MODEL_FAMILY_SVGS[chosenFamily] || MODEL_FAMILY_SVGS.gemini));
      trigger.appendChild(iconSpan);

      const valueLabel = el('span', 'cospan-model-select-label', chosen.shortLabel);
      trigger.appendChild(valueLabel);

      let triggerEffortEl = null;
      if (hasEfforts) {
        triggerEffortEl = el(
          'span',
          'cospan-model-select-effort',
          isEffortInherit ? tr.effortDefaultChip : formatEffortLabel(effectiveEffort)
        );
        triggerEffortEl.dataset.inherit = String(isEffortInherit);
        trigger.appendChild(triggerEffortEl);
      }

      const caretEl = el('span', 'cospan-model-select-caret');
      caretEl.setAttribute('aria-hidden', 'true');
      caretEl.appendChild(svgNode(CHEVRON_DOWN_SVG));
      trigger.appendChild(caretEl);

      trigger.addEventListener('mouseenter', () => {
        if (state.destroyed) return;
        if (state.openMenuKey === menuKey) {
          cancelHoverClose();
          return;
        }
        if (Date.now() < hoverSuppressUntil) return;
        cancelHoverOpen();
        cancelHoverClose();
        if (state.openMenuKey) {
          openModelMenu(menuKey, 'hover', null);
        } else {
          hoverOpenTimer = setTimeout(() => {
            hoverOpenTimer = null;
            if (state.destroyed || state.openMenuKey === menuKey) return;
            if (Date.now() < hoverSuppressUntil) return;
            openModelMenu(menuKey, 'hover', null);
          }, HOVER_OPEN_MS);
        }
      });

      trigger.addEventListener('mouseleave', () => {
        cancelHoverOpen();
        if (state.openMenuKey === menuKey) scheduleHoverClose();
      });

      trigger.addEventListener('click', () => {
        cancelHoverOpen();
        cancelHoverClose();
        if (state.openMenuKey === menuKey) {
          if (openMenuSource === 'hover' && Date.now() - openMenuOpenedAt < HOVER_PIN_CLICK_MS) {
            openMenuSource = 'click';
            return;
          }
          closeModelMenu(true);
        } else {
          openModelMenu(menuKey, 'click', {
            kind: 'option',
            key: menuKey,
            index: choices.findIndex((c) => c.value === effectiveModel),
          });
        }
      });

      trigger.addEventListener('keydown', (ev) => {
        if (!ev) return;
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          const curIdx = Math.max(
            0,
            choices.findIndex((c) => c.value === effectiveModel)
          );
          const nextIdx = ev.key === 'ArrowDown' ? curIdx : Math.max(0, choices.length - 1);
          openModelMenu(menuKey, 'keyboard', { kind: 'option', key: menuKey, index: nextIdx });
        } else if (ev.key === 'Escape' && isOpen) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          closeModelMenu(true);
        }
      });

      modelWrap.appendChild(trigger);
      if (
        pendingModelFocus &&
        pendingModelFocus.kind === 'trigger' &&
        pendingModelFocus.key === menuKey
      ) {
        deferredFocusEl = trigger;
      }

      if (isOpen) {
        const popover = el('div', 'cospan-model-popover');
        popover.dataset.cospanHost = host;
        const explicitTheme =
          (root.dataset && root.dataset.cospanTheme) ||
          (typeof document !== 'undefined' &&
            document.documentElement &&
            document.documentElement.dataset &&
            document.documentElement.dataset.cospanTheme) ||
          '';
        if (explicitTheme) popover.dataset.cospanTheme = explicitTheme;

        popover.appendChild(el('div', 'cospan-model-menu-title', tr.modelsMenuTitle));

        const { listbox, selectedEffortEl } = buildModelListbox(
          targetId,
          choices,
          effectiveModel,
          { hasEfforts, effectiveEffort, isEffortInherit, tr },
          menuKey,
          listboxId,
          `${targetId} ${kindLabel}`,
          (nextValue) => {
            clearMenuTimers();
            effortDragging = false;
            hoverSuppressUntil = Date.now() + HOVER_SUPPRESS_MS;
            state.openMenuKey = null;
            openMenuSource = null;
            renderedMenuKey = null;
            removePopover(true);
            syncModelMenuListeners();
            pendingModelFocus = { kind: 'trigger', key: menuKey };
            if (nextValue !== effectiveModel) {
              void saveModelDefault(targetId, isAsk ? 'askModel' : 'model', nextValue);
            } else {
              bumpModelsRev();
              renderModels();
            }
          }
        );
        popover.appendChild(listbox);

        if (hasEfforts) {
          popover.appendChild(
            buildEffortControl(
              tr,
              targetId,
              kind,
              kindLabel,
              efforts,
              currentEffort,
              triggerEffortEl,
              selectedEffortEl
            )
          );
        }

        popover.addEventListener('mouseenter', () => {
          cancelHoverClose();
        });
        popover.addEventListener('mouseleave', () => {
          scheduleHoverClose();
        });

        if (canPortalPopover(trigger)) {
          popover.dataset.portal = 'true';
          document.body.appendChild(popover);
        } else {
          popover.dataset.portal = 'false';
          modelWrap.appendChild(popover);
        }
        openTriggerEl = trigger;
        openPopoverEl = popover;
      }

      line.dataset.open = String(isOpen);
      line.dataset.hasEfforts = String(hasEfforts);
      line.appendChild(modelWrap);

      return line;
    }

    function hasTargetOverride(targetDefaults) {
      if (!targetDefaults) return false;
      return ['model', 'effort', 'askModel', 'askEffort'].some(
        (k) => targetDefaults[k] && targetDefaults[k] !== 'inherit'
      );
    }

    function renderModels() {
      const tr = t();
      ensureModelSection();
      const available = Boolean(adapter && typeof adapter.listModels === 'function');
      modelSection.hidden = !available;
      if (!available) return;

      const sig = `${state.lang}|${state.modelsExpanded}|${state.modelsLoading}|${state.modelsError}|${state.modelsNotice}|${state.modelsNoticeTone}|${state.openMenuKey || ''}|${state.modelsRenderRev}`;
      if (sig === lastModelsSig) return;
      lastModelsSig = sig;

      modelTitle.textContent = tr.modelsTitle;
      modelChevron.dataset.open = String(state.modelsExpanded);
      modelToggle.setAttribute('aria-expanded', String(state.modelsExpanded));
      modelToggle.title = tr.modelsHint;
      modelCollapse.dataset.open = String(state.modelsExpanded);
      modelCollapse.setAttribute('aria-hidden', String(!state.modelsExpanded));
      modelNotice.textContent = state.modelsNotice || '';
      modelNotice.dataset.tone = state.modelsNoticeTone || 'ok';
      modelNotice.dataset.seq = String(state.lastSavedSeq);
      modelNotice.hidden = !state.modelsExpanded || !state.modelsNotice;

      const animateOpen = Boolean(
        state.openMenuKey && state.openMenuKey !== renderedMenuKey && canAnimateDom()
      );
      removePopover(false);
      deferredFocusEl = null;

      if (!state.modelsExpanded) {
        renderedMenuKey = null;
        if (state.openMenuKey) {
          state.openMenuKey = null;
          openMenuSource = null;
          syncModelMenuListeners();
        }
        pendingModelFocus = null;
        return;
      }

      modelBody.textContent = '';
      if (state.modelsLoading) {
        const loadingEl = el('div', 'cospan-model-hint', tr.modelsLoading);
        loadingEl.dataset.state = 'loading';
        modelBody.appendChild(loadingEl);
        pendingModelFocus = null;
        return;
      }
      if (state.modelsError) {
        const errEl = el('div', 'cospan-model-hint', state.modelsError);
        errEl.dataset.state = 'error';
        modelBody.appendChild(errEl);
        pendingModelFocus = null;
        return;
      }
      const discovered = (state.models && state.models.targets) || {};
      const defaults = (state.models && state.models.defaults) || {};
      let rendered = 0;
      for (const targetId of MODEL_ORDER) {
        const info = discovered[targetId];
        if (!info) continue;
        rendered += 1;
        const targetDefaults = defaults[targetId] || {};
        const row = el('div', 'cospan-model-row');
        row.dataset.configured = String(hasTargetOverride(targetDefaults));

        const head = el('div', 'cospan-model-head');
        const headTop = el('div', 'cospan-model-head-top');
        const anchor = el('span', 'cospan-model-anchor');
        if (info.source) anchor.title = `${targetId} · ${info.source}`;
        if (TARGET_PIXEL_SVGS[targetId]) {
          const icon = el('span', 'cospan-model-icon');
          icon.appendChild(svgNode(TARGET_PIXEL_SVGS[targetId]));
          anchor.appendChild(icon);
        }
        anchor.appendChild(el('span', 'cospan-model-target cospan-mono', targetId));
        headTop.appendChild(anchor);

        const headMeta = el('span', 'cospan-model-head-meta');
        if (state.lastSavedTarget === targetId && state.modelsNoticeTone === 'ok') {
          const savedBadge = el('span', 'cospan-model-saved-badge', tr.modelSaved);
          savedBadge.dataset.seq = String(state.lastSavedSeq);
          headMeta.appendChild(savedBadge);
        }
        if (headMeta.children.length) headTop.appendChild(headMeta);
        head.appendChild(headTop);

        row.appendChild(head);

        const models = Array.isArray(info.models) ? info.models : [];
        if (!models.length) {
          const emptyHint = el(
            'div',
            'cospan-model-hint is-inline',
            info.warning || info.error || tr.modelsEmpty
          );
          emptyHint.dataset.state = info.error ? 'error' : 'empty';
          row.appendChild(emptyHint);
          modelBody.appendChild(row);
          continue;
        }
        const lines = el('div', 'cospan-model-lines');
        lines.append(
          buildModelLine(tr, targetId, 'send', models, targetDefaults),
          buildModelLine(tr, targetId, 'ask', models, targetDefaults)
        );
        row.appendChild(lines);
        modelBody.appendChild(row);
      }
      if (!rendered) {
        const emptyEl = el('div', 'cospan-model-hint', tr.modelsEmpty);
        emptyEl.dataset.state = 'empty';
        modelBody.appendChild(emptyEl);
      }
      if (state.openMenuKey && !openPopoverEl) {
        state.openMenuKey = null;
        openMenuSource = null;
        renderedMenuKey = null;
        syncModelMenuListeners();
      } else if (openPopoverEl) {
        if (openTriggerEl && openPopoverEl.dataset.portal === 'true') {
          positionPopover(openPopoverEl, openTriggerEl);
        }
        const activePop = openPopoverEl;
        if (animateOpen) {
          activePop.dataset.state = 'entering';
          void activePop.offsetWidth;
          window.requestAnimationFrame(() => {
            if (!state.destroyed && openPopoverEl === activePop) {
              activePop.dataset.state = 'open';
            }
          });
        } else {
          activePop.dataset.state = 'open';
        }
        renderedMenuKey = state.openMenuKey;
      } else {
        renderedMenuKey = null;
      }
      if (deferredFocusEl) {
        focusSafe(deferredFocusEl);
        deferredFocusEl = null;
      }
      pendingModelFocus = null;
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
      capCollapse.dataset.open = String(state.capExpanded);
      capCollapse.setAttribute('aria-hidden', String(!state.capExpanded));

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

      renderModels();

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
        clearMenuTimers();
        flushExitingPopovers();
        effortDragging = false;
        state.openMenuKey = null;
        openMenuSource = null;
        renderedMenuKey = null;
        removePopover(false);
        syncModelMenuListeners();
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
