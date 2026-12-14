'use strict';
/* global CospanUI */
{
  const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
  const KINDS = ['all', 'flow', 'job'];
  const I18N = {
    zh: {
      capSub: '跨宿主异步编排',
      capHintCopy: '点击任意工具复制指令',
      capHintInsert: '点击任意工具填入下方输入框',
      tasksTitle: '委派任务',
      scopeSession: '本会话',
      scopeAll: '全部',
      scopeLabel: '任务范围',
      otherRepos: '其他仓库',
      tempRepos: (n) => `临时目录 (${n})`,
      sidecarOutdated:
        'Cospan 已在本地更新，但侧边栏后台服务仍是旧版本。请重启 Antigravity（或重新加载窗口）以启用新版侧边栏。',
      emptyRepo: '这个仓库还没有委派任务',
      runningCount: (n) => `${n} 个运行中`,
      totalCount: (n) => `共 ${n} 条`,
      showMore: (n) => `再加载 10 条（剩余 ${n} 条）`,
      showLess: '收起多余',
      emptySessionTitle: '当前会话暂无委派任务',

      emptyWorkspaceTitle: '暂无委派任务',
      emptyWorkspaceSub:
        '通过 cospan 向 agy / codex / claude / dsh / grok 派发任务或运行 flow 工作流时，会实时显示在这里。',
      waitingSessionTitle: '等待打开会话',
      showAllRepos: '查看全部仓库',
      kindLabels: { all: '全部', flow: '流程', job: '任务' },
      filesTouched: (n) => `改动了 ${n} 个文件`,
      kindFilterTip: '按类型筛选',
      emptyKindTitle: (k) => (k === 'flow' ? '这里还没有流程' : '这里还没有任务'),
      emptyPageKind: (k) => (k === 'flow' ? '本页没有流程' : '本页没有任务'),
      emptyKindSub: '可以切换类型查看其他记录。',
      showAllKinds: (n) => `显示全部 (${n})`,
      queryLabel: '提问',
      replyLabel: '回复',
      liveLabel: '实时',
      verdictLabel: '结论',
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
      deleteBtn: '删除',
      deleteConfirm: '确认删除？',
      deletingBtn: '正在删除…',
      deleteTip: '删除这条历史记录',
      deleteConfirmTip: '再点一次，永久删除这条任务及其本地记录',
      deleteFlowConfirmTip: '再点一次，永久删除这个 flow 及所有子任务记录',
      stopFlow: '停止 flow',
      stopConfirm: '确认停止？',
      stopTip: '停止这个 flow',
      stopConfirmTip: '再点一次，停止这个 flow 和它正在跑的子 job',
      readOnly: '只读',
      thisSession: '本会话',
      justNow: '刚刚',
      minsAgo: (m) => `${m} 分钟前`,
      yesterday: '昨天',
      monthDay: (m, d) => `${m}月${d}日`,
      refreshTip: '刷新委派记录',
      fontAuto: '自动',
      fontTip: (mode) => `字号 · ${mode}，点击切换`,
      langTip: '切换中英文',
      took: (d) => `用时 ${d}`,
      failedSnippet: '执行失败',
      attentionSnippet: '超时可续',
      resultLabel: '结果',
      flowFailed: '执行失败',
      flowStopped: '已停止',
      taskText: '任务原文',
      viewJob: (label) => `看${label}`,
      othersRunning: (n) => `另有 ${n} 个在跑`,
      justEnded: (n) => `${n} 个刚结束`,
      needAction: (n) => `${n} 个需要处理`,
      sameSession: '同一会话',
      spawnedJobs: '派出的 job',
      runsOf: (label) => `${label} 的每一次运行`,
      detailOf: (label) => `${label} 的详情`,
      stagesOf: (name) => `${name} 的阶段`,
      failedTag: '失败',
    },
    en: {
      capSub: 'Cross-harness delegation',
      capHintCopy: 'Click any target to copy its command',
      capHintInsert: 'Click any target to insert into input',
      tasksTitle: 'Tasks',
      scopeSession: 'Session',
      scopeAll: 'All',
      scopeLabel: 'Task scope',
      otherRepos: 'Other repos',
      tempRepos: (n) => `Temporary (${n})`,
      sidecarOutdated:
        'Cospan was updated on disk while an older sidebar process is still running. ' +
        'Restart Antigravity (or reload the window) to reconnect.',
      emptyRepo: 'No tasks in this repo yet',
      runningCount: (n) => `${n} running`,
      totalCount: (n) => `${n} total`,
      showMore: (n) => `Show 10 more (${n} remaining)`,
      showLess: 'Show less',
      emptySessionTitle: 'No tasks in this session',

      emptyWorkspaceTitle: 'No delegated tasks yet',
      emptyWorkspaceSub:
        'Tasks dispatched via cospan to agy, codex, claude, dsh, grok, or ' +
        'flow workflows appear here.',
      waitingSessionTitle: 'Waiting for active session',
      showAllRepos: 'Show all repos',
      kindLabels: { all: 'All', flow: 'Flows', job: 'Jobs' },
      filesTouched: (n) => `Touched ${n} file${n === 1 ? '' : 's'}`,
      kindFilterTip: 'Filter by type',
      emptyKindTitle: (k) => (k === 'flow' ? 'No flows here yet' : 'No jobs here yet'),
      emptyPageKind: (k) => (k === 'flow' ? 'No flows on this page' : 'No jobs on this page'),
      emptyKindSub: 'Choose another type to see more tasks.',
      showAllKinds: (n) => `Show all (${n})`,
      queryLabel: 'Query',
      replyLabel: 'Reply',
      liveLabel: 'Live',
      verdictLabel: 'Verdict',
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
      deleteBtn: 'Delete',
      deleteConfirm: 'Confirm?',
      deletingBtn: 'Deleting…',
      deleteTip: 'Delete this history record',
      deleteConfirmTip: 'Click again to permanently delete this job record',
      deleteFlowConfirmTip: 'Click again to permanently delete this flow and its child jobs',
      stopFlow: 'Stop flow',
      stopConfirm: 'Confirm stop?',
      stopTip: 'Stop this flow',
      stopConfirmTip: 'Click again to stop this flow and its running child jobs',
      readOnly: 'read-only',
      thisSession: 'this session',
      justNow: 'Just now',
      minsAgo: (m) => `${m}m ago`,
      yesterday: 'Yesterday',
      monthDay: (m, d) => `${months[m - 1]} ${d}`,
      refreshTip: 'Refresh tasks',
      fontAuto: 'Auto',
      fontTip: (mode) => `Font size · ${mode}. Click to cycle`,
      langTip: 'Switch language',
      took: (d) => `took ${d}`,
      failedSnippet: 'Failed',
      attentionSnippet: 'Timed out',
      resultLabel: 'Result',
      flowFailed: 'Failed',
      flowStopped: 'Stopped',
      taskText: 'Task',
      viewJob: (label) => `Open ${label}`,
      othersRunning: (n) => `${n} other${n === 1 ? '' : 's'} running`,
      justEnded: (n) => `${n} just ended`,
      needAction: (n) => `${n} need${n === 1 ? 's' : ''} attention`,
      sameSession: 'Same session',
      spawnedJobs: 'Spawned jobs',
      runsOf: (label) => `Runs of ${label}`,
      detailOf: (label) => `${label} details`,
      stagesOf: (name) => `${name} stages`,
      failedTag: 'failed',
    },
  };

  const FONT_MODES = ['auto', '100%', '112%', '125%', '150%'];

  function hostScale(container, host) {
    // Read outside the board so its own scaled font never feeds back into Auto.
    const style = getComputedStyle(host === 'dsh' ? container : document.documentElement);
    const raw =
      (host === 'dsh' &&
        getComputedStyle(document.body).getPropertyValue('--dsh-content-font-size').trim()) ||
      style.getPropertyValue('--vscode-font-size').trim() ||
      style.getPropertyValue('--font-size').trim() ||
      (host === 'dsh' ? style.fontSize : '');
    const match = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(raw);
    const px = Number(match?.[1]);
    if (!Number.isFinite(px) || px <= 13 || px > 32) return 1;
    if (px >= 16) return 1.25;
    // Interpolate between 100% at 13px and 125% at 16px.
    return (100 + Math.round(((px - 13) * 25) / 3)) / 100;
  }

  function saved(key) {
    try {
      return localStorage.getItem('cospan-board-' + key);
    } catch {
      return null;
    }
  }
  function savePreference(key, value) {
    try {
      localStorage.setItem('cospan-board-' + key, String(value));
    } catch {
      // Storage is optional in embedded views.
    }
  }
  function readPreferences() {
    const lang = saved('lang');
    const kind = saved('kind');
    const font = saved('font');
    const fallback =
      typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? 'zh' : 'en';
    return {
      lang: lang === 'zh' || lang === 'en' ? lang : fallback,
      kind: KINDS.includes(kind) ? kind : 'all',
      font: FONT_MODES.includes(font) ? font : 'auto',
      capExpanded: saved('cap-open') === 'true',
    };
  }
  CospanUI.preferences = { KINDS, FONT_MODES, hostScale, readPreferences, savePreference, I18N };
}
