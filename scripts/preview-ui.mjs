import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { startSidecarServer } from '../src/hosts/sidebar/sidecar-server.mjs';
import { seedTrajectory } from '../tests/helpers/sidebar.mjs';

function seedPreview(home) {
  process.env.COSPAN_HOME = process.env.COSPAN_CONFIG_DIR = home;
  const roots = ['dashboard', 'services'].map((name) => path.join(home, name));
  for (const root of roots) fs.mkdirSync(root);
  function job(root, id, target, prompt, extra = {}) {
    const spec = path.join(home, id + '.json');
    const result = path.join(home, id + '.md');
    fs.writeFileSync(spec, JSON.stringify({ prompt }));
    fs.writeFileSync(result, '**All checks passed.**\n\n- Mobile layout\n- Keyboard navigation');
    return {
      id,
      target,
      cwd: root,
      spec_file: spec,
      result_file: result,
      status: 'done',
      started_at: new Date(Date.now() - 60000).toISOString(),
      finished_at: new Date().toISOString(),
      caller_session_id: 'preview',
      ...extra,
    };
  }
  const [main, other] = roots;
  const flow = job(main, 'flow-preview', 'flow', 'Ship the settings page on mobile and desktop');
  seedTrajectory(main, [
    flow,
    ...['implement', 'review'].map((stage, i) =>
      job(main, 'step-' + stage, i ? 'agy' : 'codex', stage, {
        flow_id: flow.id,
        parent_job_id: flow.id,
        flow_stage: stage,
        flow_role: i ? 'reviewer' : 'coder',
      })
    ),
    job(main, 'task-preview', 'claude', 'Check the navigation labels and keyboard shortcuts'),
  ]);
  seedTrajectory(other, [job(other, 'service-preview', 'dsh', 'Review the API response format')]);
  return roots;
}

function hostPage(url, token, roots, fixtures) {
  const uris = roots.map((root) => pathToFileURL(root).href);
  const query = new URLSearchParams({ token, workspace: uris[0] });
  if (fixtures) query.set('conversationId', 'preview');
  return `<!doctype html>
<meta charset="utf-8">
<title>Cospan sidebar preview</title>
<style>
  body{margin:0;background:#e5e7eb;font:14px system-ui;
       display:flex;flex-direction:column;height:100vh}
  header{padding:12px;display:flex;gap:16px;flex-wrap:wrap;background:white}
  iframe{border:none;max-width:100%;margin:auto;flex:1;min-height:0}
</style>
<header>
  <strong>Cospan · ${fixtures ? 'Fixtures' : 'Local jobs'}</strong>
  <label>Width <select id="width">
    <option>300px</option><option selected>340px</option><option>420px</option>
    <option value="100%">Fluid</option>
  </select></label>
  <label>Theme <select id="theme"><option>Light</option><option>Dark</option></select></label>
  <label>Workspace <select id="roots"><option>Single</option><option>Multi</option></select></label>
  <label>Host font <select id="font">
    <option>12px</option><option selected>13px</option><option>14px</option>
    <option>16px</option><option>20px</option>
  </select></label>
</header>
<iframe title="Cospan sidebar" allow="clipboard-write"></iframe>
<script>
  const rail=document.querySelector('iframe');
  const value=id=>document.getElementById(id).value;
  const send=(type,payload)=>rail.contentWindow.postMessage({type,payload},'${url}');
  function update(){
    rail.style.width=value('width');
    const dark=value('theme')==='Dark';
    send('theme-change',{cssVariables:{
      '--background':dark?'#1c1e22':'#ffffff',
      '--foreground':dark?'#eeeeee':'#1f2328',
      '--vscode-font-size':value('font')
    }});
    const roots=${JSON.stringify(uris)};
    send('workspace-change',{workspaceUris:value('roots')==='Multi'?roots:roots.slice(0,1)});
  }
  rail.onload=update;
  document.addEventListener('change',update);
  rail.src='${url}/?${query}';
</script>`;
}

const {
  values: { fixtures, port },
} = parseArgs({
  options: { fixtures: { type: 'boolean' }, port: { type: 'string', default: '0' } },
});
const home = fixtures && fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-preview-'));
if (home) process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const roots = fixtures ? seedPreview(home) : [process.cwd(), path.dirname(process.cwd())];
const token = randomUUID();
const sidecar = await startSidecarServer({ port: 0, token, quiet: true, reloadAssets: true });
const page = hostPage(sidecar.url, token, roots, fixtures);
// Only the printed URL can obtain the iframe token. Keep the dev wrapper off the shipped server.
const host = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/favicon.ico') {
    res.writeHead(204).end();
    return;
  }
  if (req.method !== 'GET' || req.url !== '/' + token) {
    res.writeHead(404).end();
    return;
  }
  res
    .writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    })
    .end(page);
});
try {
  host.listen(Number(port), sidecar.host);
  await once(host, 'listening');
  console.log(`Cospan preview at http://${sidecar.host}:${host.address().port}/${token}`);
  await new Promise((done) => {
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
} finally {
  host.close();
  host.closeAllConnections();
  await sidecar.close();
}
