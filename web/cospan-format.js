'use strict';
/* global CospanUI */
{
  const kindOf = (job) => (job.target === 'flow' ? 'flow' : 'job');
  function formatClockDuration(ms) {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${String(rem).padStart(2, '0')}`;
  }

  // Compact on purpose: the list's right column must stay narrow. The full stamp is the tooltip.
  function formatTimeTag(isoStr, t) {
    if (!isoStr) return '';
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return '';
    const now = new Date();
    const d = new Date(ms);
    const diffSec = Math.floor((now.getTime() - ms) / 1000);
    if (diffSec >= 0 && diffSec < 60) return t.justNow;
    if (diffSec >= 60 && diffSec < 3600) return t.minsAgo(Math.floor(diffSec / 60));
    const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((dayStart(now) - dayStart(d)) / 86400000);
    if (days === 0) return fullStamp(isoStr).slice(11);
    if (days === 1) return t.yesterday;
    if (d.getFullYear() === now.getFullYear()) return t.monthDay(d.getMonth() + 1, d.getDate());
    return fullStamp(isoStr).slice(0, 10);
  }

  function fullStamp(isoStr) {
    const d = new Date(Date.parse(isoStr));
    if (!Number.isFinite(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  const EMBEDDED_EFFORT_PREFIX_RE = /^(?:gemini-|claude-)/i;
  const EMBEDDED_EFFORT_SUFFIX_RE = /^(.*)-(low|medium|high|xhigh)$/i;

  function shortModelLabel(model, effort) {
    const base = String(model || '').trim();
    const eff = String(effort || '').trim();
    if (!base) return eff ? `default · ${eff}` : 'default';
    let stem = base;
    let shownEffort = eff;
    if (EMBEDDED_EFFORT_PREFIX_RE.test(base)) {
      const m = EMBEDDED_EFFORT_SUFFIX_RE.exec(base);
      if (m && EMBEDDED_EFFORT_PREFIX_RE.test(m[1])) {
        stem = m[1];
        if (!shownEffort) shownEffort = m[2].toLowerCase();
      }
    }
    const compact = stem
      .replace(/^gemini-/, '')
      .replace(/^deepseek-/, '')
      .replace(/^claude-/, '')
      .replace(/^gpt-/, '')
      .replace(/^grok-/, '');
    if (shownEffort) {
      const suffix = `-${shownEffort.toLowerCase()}`;
      if (compact.toLowerCase().endsWith(suffix)) {
        const trimmed = compact.slice(0, -suffix.length);
        return trimmed ? `${trimmed} · ${shownEffort}` : compact;
      }
      return `${compact} · ${shownEffort}`;
    }
    return compact;
  }

  function formatActivityItem(act) {
    if (!act) return '';
    if (typeof act === 'string') return act.trim();
    const tool = String(act.tool || act.kind || act.label || 'step').trim();
    const detail = activityDetail(act);
    return detail ? `${tool}: ${detail.slice(0, 36)}` : tool;
  }

  function activityDetail(act) {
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
    return detail;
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

  function isLongBlock(text, maxLines, maxChars) {
    if (!text) return false;
    return text.split(/\r?\n/u).length > maxLines || text.length > maxChars;
  }

  function liveLine(job, tr) {
    const acts = Array.isArray(job.recent_activities) ? job.recent_activities : [];
    const last = acts.length ? formatActivityItem(acts[acts.length - 1]) : '';
    if (last) return last;
    const firstLine = String(job.latest_text || '')
      .split(/\r?\n/u)
      .map((s) => s.trim())
      .find(Boolean);
    return firstLine ? firstLine.replace(/^#+\s*/u, '').slice(0, 160) : tr.liveWaiting;
  }

  // Refine evaluators answer with `{ verdict, summary, feedback }`; show the prose, not the JSON.
  function formatEvalReply(text) {
    const raw = String(text || '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end <= start) return raw;
    try {
      const data = JSON.parse(raw.slice(start, end + 1));
      if (!data || typeof data.verdict !== 'string') return raw;
      const parts = [data.summary, data.feedback].filter((s) => typeof s === 'string' && s.trim());
      return parts.length ? parts.join('\n\n') : raw;
    } catch {
      return raw;
    }
  }

  // The flow result ends with a trace profile table; the flow page already draws the stages.
  function stripFlowFooter(text) {
    const raw = String(text || '');
    const at = raw.indexOf('[cospan flow profile:');
    return (at === -1 ? raw : raw.slice(0, at)).replace(/\n-{3,}\s*$/u, '').trim();
  }

  function buildMetaTooltip(job, tr) {
    const parts = [];
    if (job.prompt_preview) parts.push(job.prompt_preview);
    if (job.target !== 'flow' && job.model) {
      parts.push(job.effort ? `${job.model} · ${job.effort}` : job.model);
    }
    if (job.caller_match) parts.push(tr.thisSession);
    if (job.worktree_name) parts.push(`wt:${job.worktree_name}`);
    if (job.readonly) parts.push(tr.readOnly);
    parts.push(job.id);
    return parts.join('\n');
  }

  function repoCounts(info, kind) {
    if (kind !== 'all' && info.counts && info.counts[kind]) {
      return info.counts[kind];
    }
    return { total: info.total || 0, running: info.running || 0 };
  }

  CospanUI.format = {
    kindOf,
    formatClockDuration,
    formatTimeTag,
    fullStamp,
    shortModelLabel,
    collapseActivities,
    isLongBlock,
    liveLine,
    formatEvalReply,
    stripFlowFooter,
    buildMetaTooltip,
    repoCounts,
  };
}
