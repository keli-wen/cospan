'use strict';
/* global CospanFlowView */
/* exported CospanUI */
// Classic scripts share these helpers, never a mounted board's state.
const CospanUI = { OPEN_WAIT_MS: 300 };
{
  // ───────────── keyed patcher ─────────────
  // vnode: { tag, key, cls, attrs, data, text | html | kids | node, on }
  // `node` mounts an existing element as-is (used for the shared job detail component).
  function h(tag, props, ...rest) {
    const p = props || {};
    const flat = rest.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false);
    const v = {
      tag,
      key: p.key === undefined ? null : String(p.key),
      cls: p.class || '',
      attrs: p.attrs || null,
      data: p.data || null,
      on: p.onclick || null,
      html: p.html,
      node: p.node || null,
    };
    if (v.html === undefined && !v.node) {
      if (flat.every((k) => typeof k === 'string' || typeof k === 'number')) {
        v.text = flat.join('');
      } else {
        v.kids = flat.map((k) => (typeof k === 'object' ? k : h('span', null, String(k))));
      }
    }
    return v;
  }

  function setAttrs(node, next) {
    const prev = node.__va || {};
    const stored = {};
    for (const [k, val] of Object.entries(next || {})) {
      if (val === null || val === undefined || val === false) continue;
      stored[k] = val === true ? '' : String(val);
      if (prev[k] !== stored[k]) node.setAttribute(k, stored[k]);
    }
    for (const k of Object.keys(prev)) {
      if (!(k in stored) && node.removeAttribute) node.removeAttribute(k);
    }
    node.__va = stored;
  }

  function setData(node, next) {
    const prev = node.__vd || {};
    const stored = {};
    for (const [k, val] of Object.entries(next || {})) {
      if (val === null || val === undefined) continue;
      stored[k] = String(val);
      if (prev[k] !== stored[k]) node.dataset[k] = stored[k];
    }
    for (const k of Object.keys(prev)) if (!(k in stored)) delete node.dataset[k];
    node.__vd = stored;
  }

  function setContent(node, v) {
    if (v.html !== undefined) {
      if (node.__vhtml !== v.html) {
        node.innerHTML = v.html;
        node.__vhtml = v.html;
      }
      node.__vt = undefined;
      return;
    }
    if (v.text !== undefined) {
      if (node.__vt !== v.text) {
        node.textContent = v.text;
        node.__vt = v.text;
      }
      node.__vhtml = undefined;
      return;
    }
    if (node.__vt !== undefined || node.__vhtml !== undefined) {
      node.textContent = '';
      node.__vt = undefined;
      node.__vhtml = undefined;
    }
    patchChildren(node, v.kids || []);
  }

  function updateNode(node, v) {
    if (node.__vc !== v.cls) {
      node.className = v.cls;
      node.__vc = v.cls;
    }
    setAttrs(node, v.attrs);
    setData(node, v.data);
    node.__vh = v.on;
    setContent(node, v);
  }

  function createNode(v, key) {
    const node = document.createElement(v.tag);
    node.__vtag = v.tag;
    node.__vk = key;
    node.addEventListener('click', (ev) => {
      if (typeof node.__vh === 'function') node.__vh(ev);
    });
    updateNode(node, v);
    return node;
  }

  function patchChildren(parent, vkids) {
    const pool = new Map();
    for (const child of Array.from(parent.children || [])) {
      if (child.__vk !== undefined) pool.set(child.__vk, child);
    }
    const keep = new Set();
    const nodes = [];
    vkids.forEach((v, i) => {
      let node;
      if (v.node) node = v.node;
      else {
        const key = v.key !== null ? `k:${v.key}` : `i:${i}:${v.tag}`;
        node = pool.get(key);
        if (!node || node.__vtag !== v.tag || keep.has(node)) node = createNode(v, key);
        else updateNode(node, v);
      }
      if (!keep.has(node)) {
        keep.add(node);
        nodes.push(node);
      }
    });
    for (const child of Array.from(parent.children || [])) {
      if (!keep.has(child)) child.remove();
    }
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const ref = (parent.children && parent.children[i]) || null;
      if (node !== ref) parent.insertBefore(node, ref);
    }
  }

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

  function setText(node, text) {
    const next = String(text ?? '');
    if (node.textContent !== next) node.textContent = next;
  }

  function setClass(node, cls) {
    if (node.className !== cls) node.className = cls;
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
      const bMatch = /^([-*]|\d+\.)\s+(.+)$/u.exec(trimmed);
      if (bMatch) {
        const tag = /\d/u.test(bMatch[1]) ? 'ol' : 'ul';
        if (listEl && String(listEl.tagName).toLowerCase() !== tag) flushList();
        if (!listEl) {
          listEl = el(tag, 'cospan-md-list');
          if (tag === 'ol') listEl.start = parseInt(bMatch[1], 10);
        }
        const li = el('li');
        appendInlineRichNodes(li, bMatch[2]);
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

  Object.assign(CospanFlowView, { h, patch: patchChildren });
  CospanUI.dom = { el, svgNode, setText, setClass, renderFormattedMarkdown, copyTextSafe };
}
