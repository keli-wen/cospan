import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FAKE_FILES } from '../helpers/paths.mjs';
import { buildChildEnv, makeTempGitRepo, rmTree, runCospan } from '../helpers/windows.mjs';
import { writeSettledJobResponse } from '../../src/runtime/jobs/diagnostics.mjs';
import { writeOutputFile } from '../../src/runtime/file-io.mjs';

const UNICODE_SAMPLE = '你好世界 — café 🚀';

function assertNoUtf8Bom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, `${filePath} must not start with UTF-8 BOM`);
  return buf.toString('utf8');
}

function withOutputFixture(fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-output-flag-')));
  const repo = makeTempGitRepo(root);
  const home = path.join(root, 'cospan-home');
  fs.mkdirSync(home, { recursive: true });
  const env = buildChildEnv({
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_NO_UPDATE_CHECK: '1',
    USERPROFILE: home,
    AGY_BIN: FAKE_FILES.agy,
    CODEX_BIN: FAKE_FILES.codex,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
  });
  const startedIds = [];
  const run = (args, extraEnv = {}) => {
    const res = runCospan(args, {
      cwd: repo,
      env: { ...env, ...extraEnv },
    });
    const match = /\[cospan\] job (\S+) started/.exec(res.stderr);
    if (match) startedIds.push(match[1]);
    return res;
  };
  try {
    return fn({ root, repo, home, env, run, startedIds });
  } finally {
    for (const id of startedIds) {
      runCospan(['cancel', id], { cwd: repo, env });
    }
    rmTree(root);
  }
}

test('send/continue/restart --wait --output write nested UTF-8 deliverables', () =>
  withOutputFixture(({ repo, run }) => {
    const sendRel = path.join('nested', 'deep', 'send.md');
    const sendAbs = path.join(repo, sendRel);
    const sendRes = run([
      'send',
      '--to',
      'codex',
      '--wait',
      '--readonly',
      '--output',
      sendRel,
      '--prompt',
      UNICODE_SAMPLE,
    ]);
    assert.equal(sendRes.code, 0, sendRes.stderr);
    assert.equal(sendRes.stdout, '');
    const jobId = /\[cospan\] job (codex-\S+) started/.exec(sendRes.stderr)?.[1];
    assert.ok(jobId, `missing job id in stderr: ${sendRes.stderr}`);
    assert.ok(sendRes.stderr.includes(`[cospan] wrote output to ${sendAbs} (`), sendRes.stderr);

    const sendBody = assertNoUtf8Bom(sendAbs);
    assert.match(sendBody, new RegExp(`^# Job ${jobId} \\(target=codex, readonly, status=done`));
    assert.ok(sendBody.includes(UNICODE_SAMPLE), sendBody);

    const contAbs = path.join(repo, 'out', 'continue.md');
    const contRes = run([
      'continue',
      '--id',
      jobId,
      '--wait',
      '--output',
      contAbs,
      '--prompt',
      `cont ${UNICODE_SAMPLE}`,
    ]);
    assert.equal(contRes.code, 0, contRes.stderr);
    assert.equal(contRes.stdout, '');
    assert.ok(contRes.stderr.includes(`[cospan] wrote output to ${contAbs} (`), contRes.stderr);
    const contBody = assertNoUtf8Bom(contAbs);
    assert.match(contBody, /resumed=true/);
    assert.ok(contBody.includes(`cont ${UNICODE_SAMPLE}`), contBody);

    const restartAbs = path.join(repo, 'out', 'restart.md');
    const restartRes = run(['restart', jobId, '--wait', '--output', restartAbs]);
    assert.equal(restartRes.code, 0, restartRes.stderr);
    assert.equal(restartRes.stdout, '');
    const restartBody = assertNoUtf8Bom(restartAbs);
    assert.match(restartBody, /status=done/);
    assert.ok(restartBody.includes(UNICODE_SAMPLE), restartBody);
  }));

test('ask --output writes trimmed UTF-8 response without BOM and silences stdout', () =>
  withOutputFixture(({ repo, run }) => {
    const outPath = path.join(repo, 'ask', 'answer.md');
    const res = run(['ask', '--to', 'codex', '--output', outPath, '--prompt', UNICODE_SAMPLE]);
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /\[cospan\] ask target=codex/);
    assert.ok(res.stderr.includes(`[cospan] wrote output to ${outPath} (`), res.stderr);

    const content = assertNoUtf8Bom(outPath);
    assert.ok(content.endsWith('\n'));
    assert.equal(content.endsWith('\n\n'), false);
    assert.ok(content.includes(UNICODE_SAMPLE), content);
  }));

test('wait <id> and result [<id>] --output write exact deliverable', () =>
  withOutputFixture(({ repo, run, startedIds }) => {
    const startRes = run(['send', '--to', 'codex', '--prompt', UNICODE_SAMPLE]);
    assert.equal(startRes.code, 0, startRes.stderr);
    const jobId = /Job (codex-\S+) started/.exec(startRes.stdout)?.[1];
    assert.ok(jobId, startRes.stdout);
    startedIds.push(jobId);

    const waitOut = path.join(repo, 'wait', 'single.md');
    const waitRes = run(['wait', jobId, '--output', waitOut]);
    assert.equal(waitRes.code, 0, waitRes.stderr);
    assert.equal(waitRes.stdout, '');
    assert.ok(waitRes.stderr.includes(`[cospan] wrote output to ${waitOut} (`), waitRes.stderr);
    const waitBody = assertNoUtf8Bom(waitOut);
    assert.match(waitBody, new RegExp(`^# Job ${jobId} \\(target=codex`));
    assert.ok(waitBody.includes(UNICODE_SAMPLE), waitBody);

    const resultByIdOut = path.join(repo, 'res', 'by-id.md');
    const resultById = run(['result', jobId, '--output', resultByIdOut]);
    assert.equal(resultById.code, 0, resultById.stderr);
    assert.equal(resultById.stdout, '');
    assert.equal(assertNoUtf8Bom(resultByIdOut), waitBody);

    const latestOut = path.join(repo, 'res', 'latest.md');
    const latestRes = run(['result', '--output', latestOut]);
    assert.equal(latestRes.code, 0, latestRes.stderr);
    assert.equal(latestRes.stdout, '');
    assert.equal(assertNoUtf8Bom(latestOut), waitBody);
  }));

test('rejects unsupported --output combinations with non-zero exit', () =>
  withOutputFixture(({ repo, run }) => {
    const out = path.join(repo, 'rejected.md');
    const cases = [
      ['send', ['send', '--to', 'codex', '--output', out, '--prompt', 'x']],
      ['continue', ['continue', '--id', 'j1', '--output', out, '--prompt', 'x']],
      ['restart', ['restart', 'j1', '--output', out]],
      ['wait-multi', ['wait', 'id1', 'id2', '--output', out]],
      ['observe', ['observe', 'j1', '--output', out]],
      [
        'send-json',
        ['send', '--to', 'codex', '--wait', '--json', '--output', out, '--prompt', 'x'],
      ],
      ['flow', ['flow', 'sample', '--output', out, '--prompt', 'x']],
      ['config', ['config', '--output', out]],
      ['doctor', ['doctor', '--output', out]],
      ['install', ['install', '--output', out]],
      ['empty', ['send', '--to', 'codex', '--wait', '--output', '', '--prompt', 'x']],
      ['whitespace', ['ask', '--to', 'codex', '--output', '   ', '--prompt', 'x']],
      ['inline-empty', ['result', '--output=']],
    ];
    for (const [label, args] of cases) {
      const res = run(args);
      assert.notEqual(res.code, 0, `${label} should fail`);
      assert.match(res.stderr, /--output/, `${label} stderr should mention --output`);
      assert.equal(fs.existsSync(out), false, `${label} must not create output file`);
    }

    const helpRes = run(['--help']);
    assert.equal(helpRes.code, 0);
    for (const cmd of ['send', 'ask', 'continue', 'wait', 'result', 'restart']) {
      const section = helpRes.stdout.slice(helpRes.stdout.indexOf(`cospan ${cmd}`));
      assert.match(section, /\[--output <p>\]/, `help should document --output on ${cmd}`);
    }

    const helpWithOutput = run(['send', '--output', out, '--help']);
    assert.equal(helpWithOutput.code, 0, helpWithOutput.stderr);
    assert.match(helpWithOutput.stdout, /Usage:/);
  }));

test('fails fast before launching work when --output path cannot be a regular file', () =>
  withOutputFixture(({ repo, run }) => {
    const existingDir = path.join(repo, 'existing-dir');
    fs.mkdirSync(existingDir);
    const parentIsFile = path.join(repo, 'README.md', 'out.md');
    const trailingSep = `trailing-dir${path.sep}`;

    for (const badPath of [existingDir, parentIsFile, trailingSep]) {
      const sendRes = run(
        ['send', '--to', 'codex', '--wait', '--output', badPath, '--prompt', 'should not start'],
        { FAKE_CODEX_HANG: '1' }
      );
      assert.notEqual(sendRes.code, 0, `send should fail fast for ${badPath}`);
      assert.match(sendRes.stderr, /--output/, sendRes.stderr);
      assert.equal(sendRes.stderr.includes('started'), false, sendRes.stderr);

      const askRes = run(
        ['ask', '--to', 'codex', '--output', badPath, '--prompt', 'should not run'],
        { FAKE_CODEX_HANG: '1' }
      );
      assert.notEqual(askRes.code, 0, `ask should fail fast for ${badPath}`);
      assert.match(askRes.stderr, /--output/, askRes.stderr);
      assert.equal(askRes.stderr.includes('[cospan] ask'), false, askRes.stderr);
    }
    assert.equal(fs.existsSync(path.join(repo, 'trailing-dir')), false);
  }));

test('running job exits 2 without creating or overwriting --output', () =>
  withOutputFixture(({ repo, run, startedIds }) => {
    const startRes = run(['send', '--to', 'codex', '--prompt', 'hang forever'], {
      FAKE_CODEX_HANG: '1',
    });
    assert.equal(startRes.code, 0, startRes.stderr);
    const jobId = /Job (codex-\S+) started/.exec(startRes.stdout)?.[1];
    assert.ok(jobId, startRes.stdout);
    startedIds.push(jobId);

    const existing = path.join(repo, 'keep.md');
    fs.writeFileSync(existing, 'ORIGINAL_CONTENT\n', 'utf8');
    const missing = path.join(repo, 'should-not-exist.md');

    const resExisting = run(['wait', jobId, '--timeout', '0s', '--output', existing]);
    assert.equal(resExisting.code, 2, resExisting.stderr);
    assert.equal(JSON.parse(resExisting.stdout).status, 'running');
    assert.equal(fs.readFileSync(existing, 'utf8'), 'ORIGINAL_CONTENT\n');

    const resMissing = run(['wait', jobId, '--timeout', '0s', '--output', missing]);
    assert.equal(resMissing.code, 2, resMissing.stderr);
    assert.equal(fs.existsSync(missing), false);
  }));

test('terminal non-done job with stored result writes deliverable and keeps exit code', () =>
  withOutputFixture(({ repo, run }) => {
    const attentionOut = path.join(repo, 'status', 'attention.md');
    const attentionRes = run(
      [
        'send',
        '--to',
        'codex',
        '--wait',
        '--timeout',
        '1s',
        '--output',
        attentionOut,
        '--prompt',
        'slow task',
      ],
      { FAKE_CODEX_HANG: '1' }
    );
    assert.equal(attentionRes.code, 5, attentionRes.stderr);
    assert.equal(attentionRes.stdout, '');
    assert.ok(
      attentionRes.stderr.includes(`[cospan] wrote output to ${attentionOut} (`),
      attentionRes.stderr
    );
    const attentionBody = assertNoUtf8Bom(attentionOut);
    assert.match(attentionBody, /status=attention/);

    const failOut = path.join(repo, 'status', 'error.md');
    const failRes = run(
      ['send', '--to', 'codex', '--wait', '--output', failOut, '--prompt', 'fail task'],
      { FAKE_CODEX_FAIL: '1' }
    );
    assert.equal(failRes.code, 3, failRes.stderr);
    assert.equal(failRes.stdout, '');
    assert.match(assertNoUtf8Bom(failOut), /status=error/);
  }));

test('terminal job without result_file leaves --output untouched and keeps diagnostics', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-output-missing-'));
  const origStdout = process.stdout.write;
  const origStderr = process.stderr.write;
  try {
    const logFile = path.join(root, 'job.log');
    fs.writeFileSync(logFile, 'warning details\n', 'utf8');
    const outMissing = path.join(root, 'missing-target.md');
    const missingJob = {
      id: 'codex-261201000000-abcdef',
      target: 'codex',
      readonly: true,
      status: 'error',
      started_at: '2026-12-01T00:00:00.000Z',
      finished_at: '2026-12-01T00:00:01.000Z',
      pid: process.pid,
      result_file: path.join(root, 'does-not-exist.md'),
      log_file: logFile,
    };

    let stdout = '';
    process.stdout.write = (chunk) => {
      stdout += String(chunk);
      return true;
    };
    writeSettledJobResponse(missingJob, 'error', { outputPath: outMissing });
    process.stdout.write = origStdout;

    assert.equal(fs.existsSync(outMissing), false);
    assert.match(stdout, /no stored result/);

    const resultFile = path.join(root, 'job.result.md');
    fs.writeFileSync(resultFile, `WARN_BODY ${UNICODE_SAMPLE}\n`, 'utf8');
    const warnOut = path.join(root, 'warn', 'out.md');
    const warnJob = { ...missingJob, status: 'done', warnings: true, result_file: resultFile };
    stdout = '';
    let stderr = '';
    process.stdout.write = (chunk) => {
      stdout += String(chunk);
      return true;
    };
    process.stderr.write = (chunk) => {
      stderr += String(chunk);
      return true;
    };
    writeSettledJobResponse(warnJob, 'done', { outputPath: warnOut });
    process.stdout.write = origStdout;
    process.stderr.write = origStderr;

    assert.equal(stdout, '');
    assert.match(stderr, /wrote output to/);
    assert.match(stderr, /Job diagnostics \(tail/);
    assert.ok(assertNoUtf8Bom(warnOut).includes(UNICODE_SAMPLE));

    const dirTarget = path.join(root, 'existing-dir');
    fs.mkdirSync(dirTarget);
    assert.throws(() => writeOutputFile(dirTarget, 'data\n'));
    const leftovers = fs.readdirSync(root).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    process.stdout.write = origStdout;
    process.stderr.write = origStderr;
    rmTree(root);
  }
});
