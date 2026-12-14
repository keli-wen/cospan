import { BOARD_CSS, BOARD_SCRIPTS } from '../../src/hosts/sidebar/ui-assets.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  buildChildEnv,
  COSPAN_BIN,
  FAKE_FILES,
  makeTempGitRepo,
  rmTree,
  ROOT_DIR,
  runCospan,
  spawnTracked,
  WIN_ONLY,
} from '../helpers/windows.mjs';

test(
  'win32 CreateProcessW ceiling: agy handles 40 KiB prompt via --prompt-file without ENAMETOOLONG',
  WIN_ONLY,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-win-40k-'));
    try {
      const repo = makeTempGitRepo(root);
      const home = path.join(root, 'cospan-home');
      fs.mkdirSync(home, { recursive: true });
      const bigPrompt = 'A'.repeat(40_000);
      const promptFile = path.join(root, 'prompt-40k.txt');
      fs.writeFileSync(promptFile, bigPrompt, 'utf8');

      const env = buildChildEnv({
        AGY_BIN: FAKE_FILES.agy,
        COSPAN_HOME: home,
        COSPAN_CONFIG_DIR: home,
        COSPAN_NO_UPDATE_CHECK: '1',
      });
      const sendRes = runCospan(
        ['send', '--to', 'agy', '--raw', '--prompt-file', promptFile, '--json'],
        { cwd: repo, env }
      );
      assert.equal(sendRes.code, 0, sendRes.stderr);
      const { job_id: jobId } = JSON.parse(sendRes.stdout);

      const waitRes = runCospan(['wait', jobId, '--timeout', '30s'], { cwd: repo, env });
      assert.equal(
        waitRes.code,
        0,
        `agy 40KiB job failed (code ${waitRes.code}):\n${waitRes.stdout}\n${waitRes.stderr}`
      );
      const marker = 'prompt_echo=';
      const idx = waitRes.stdout.indexOf(marker);
      assert.ok(idx >= 0, 'expected prompt_echo= in agy deliverable');
      const echoed = waitRes.stdout.slice(idx + marker.length).trimEnd();
      assert.equal(echoed.length, bigPrompt.length);
      assert.equal(echoed, bigPrompt);
    } finally {
      rmTree(root);
    }
  }
);

test(
  'win32 NTFS lock resilience: updateState fails instead of wiping state.json under exclusive lock',
  WIN_ONLY,
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-win-lock-'));
    t.after(() => rmTree(root));

    const repo = makeTempGitRepo(root);
    const home = path.join(root, 'cospan-home');
    fs.mkdirSync(home, { recursive: true });
    const jobStoreUrl = pathToFileURL(
      path.join(ROOT_DIR, 'src', 'runtime', 'jobs', 'store.mjs')
    ).href;
    const childEnv = buildChildEnv({ COSPAN_HOME: home, COSPAN_CONFIG_DIR: home });

    const seedScript = [
      "import path from 'node:path';",
      `import { updateState, workspaceStateDir } from ${JSON.stringify(jobStoreUrl)};`,
      `const repo = ${JSON.stringify(repo)};`,
      'updateState((s) => {',
      "  s.jobs.push({ id: 'win-lock-initial-001', target: 'agy', status: 'done' });",
      '}, repo);',
      "process.stdout.write(path.join(workspaceStateDir(repo), 'state.json'));",
    ].join('\n');
    const seed = spawnSync(process.execPath, ['--input-type=module', '-e', seedScript], {
      cwd: repo,
      env: childEnv,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(seed.status, 0, seed.stderr);
    const stateFile = seed.stdout.trim();
    const initial = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(initial.jobs.length, 1);

    const updateScript = [
      `import { updateState } from ${JSON.stringify(jobStoreUrl)};`,
      "process.stdout.write('NODE_READY\\n');",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.once('data', () => {",
      '  let sawJobs = null;',
      '  try {',
      '    updateState((s) => {',
      '      sawJobs = s.jobs.length;',
      "      s.jobs.push({ id: 'win-lock-second-002', target: 'agy', status: 'done' });",
      `    }, ${JSON.stringify(repo)});`,
      "    process.stdout.write('RESULT:' + JSON.stringify({ threw: false, sawJobs }) + '\\n');",
      '  } catch (err) {',
      '    const out = { threw: true, code: err.code || null, sawJobs };',
      "    process.stdout.write('RESULT:' + JSON.stringify(out) + '\\n');",
      '  }',
      '  process.exit(0);',
      '});',
    ].join('\n');

    const updater = spawnTracked(process.execPath, ['--input-type=module', '-e', updateScript], {
      cwd: repo,
      env: childEnv,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    t.after(() => {
      try {
        updater.child.kill();
      } catch {}
    });
    await updater.waitForStdout('NODE_READY');

    const psCmd =
      "$fs = [System.IO.File]::Open($env:LOCK_TARGET, 'Open', 'ReadWrite', 'None'); " +
      "[Console]::Out.WriteLine('LOCKED'); [Console]::Out.Flush(); " +
      'Start-Sleep -Milliseconds 1200; $fs.Close()';
    const locker = spawnTracked(
      'powershell',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psCmd],
      {
        env: buildChildEnv({ LOCK_TARGET: stateFile }),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    t.after(() => {
      try {
        locker.child.kill();
      } catch {}
    });
    await locker.waitForStdout('LOCKED');

    updater.child.stdin.end('GO\n');
    const [updateRes, lockRes] = await Promise.all([updater.exited, locker.exited]);
    assert.equal(lockRes.code, 0, lockRes.stderr);
    assert.equal(updateRes.code, 0, updateRes.stderr);

    const resultLine = updateRes.stdout.split(/\r?\n/).find((line) => line.startsWith('RESULT:'));
    assert.ok(resultLine, `expected RESULT line, got: ${updateRes.stdout}`);
    const result = JSON.parse(resultLine.slice('RESULT:'.length));
    assert.equal(result.threw, true, 'updateState must fail rather than succeed with wiped state');
    assert.equal(result.sawJobs, null, 'mutator must not run on empty state when loadState fails');

    const after = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(after.jobs.length, 1, 'state.json must retain original job record after unlock');
    assert.equal(after.jobs[0].id, 'win-lock-initial-001');
  }
);

test('CRLF resilience: buildDshClientBundle strips globalThis footer on CRLF input', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-win-crlf-'));
  try {
    const installDir = path.join(root, 'src', 'hosts', 'install');
    const webDir = path.join(root, 'web');
    const dshDir = path.join(root, 'dsh');
    fs.mkdirSync(installDir, { recursive: true });
    fs.mkdirSync(webDir, { recursive: true });
    fs.mkdirSync(dshDir, { recursive: true });

    const toCrlf = (text) => text.replace(/\r?\n/g, '\r\n');
    fs.copyFileSync(
      path.join(ROOT_DIR, 'src', 'hosts', 'install', 'dsh-client-sync.mjs'),
      path.join(installDir, 'dsh-client-sync.mjs')
    );
    const sidebarDir = path.join(root, 'src', 'hosts', 'sidebar');
    fs.mkdirSync(sidebarDir);
    fs.copyFileSync(
      path.join(ROOT_DIR, 'src', 'hosts', 'sidebar', 'ui-assets.mjs'),
      path.join(sidebarDir, 'ui-assets.mjs')
    );
    for (const file of [BOARD_CSS, ...BOARD_SCRIPTS]) {
      fs.writeFileSync(
        path.join(webDir, file),
        toCrlf(fs.readFileSync(path.join(ROOT_DIR, 'web', file), 'utf8'))
      );
    }
    fs.writeFileSync(
      path.join(dshDir, 'client-bridge.js'),
      toCrlf(fs.readFileSync(path.join(ROOT_DIR, 'dsh', 'client-bridge.js'), 'utf8'))
    );

    const mod = await import(pathToFileURL(path.join(installDir, 'dsh-client-sync.mjs')).href);
    const bundle = mod.buildDshClientBundle();
    assert.doesNotMatch(
      bundle,
      /if \(typeof globalThis !== 'undefined'\)/,
      'buildDshClientBundle must strip the globalThis footer even for CRLF cospan-board.js'
    );
    assert.doesNotMatch(bundle, /globalThis\.CospanBoard\s*=/);
    assert.doesNotMatch(bundle, /globalThis\.CospanFlowView\s*=/);
  } finally {
    rmTree(root);
  }
});

function quoteWin32Arg(arg) {
  const s = String(arg);
  if (s.length > 0 && !/[\s"]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

const JOB_OBJECT_RUNNER_PS1 = [
  "Add-Type -Language CSharp -TypeDefinition @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public static class CospanJobObjectRunner {',
  '  const uint CREATE_SUSPENDED = 0x00000004;',
  '  const uint CREATE_NO_WINDOW = 0x08000000;',
  '  const uint STARTF_USESTDHANDLES = 0x00000100;',
  '  const int JobObjectExtendedLimitInformation = 9;',
  '  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;',
  '  const uint INFINITE = 0xFFFFFFFF;',
  '  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION {',
  '    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;',
  '    public uint LimitFlags;',
  '    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;',
  '    public uint ActiveProcessLimit;',
  '    public UIntPtr Affinity;',
  '    public uint PriorityClass, SchedulingClass;',
  '  }',
  '  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS {',
  '    public ulong R1, W1, O1, R2, W2, O2;',
  '  }',
  '  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {',
  '    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;',
  '    public IO_COUNTERS IoInfo;',
  '    public UIntPtr P1, P2, P3, P4;',
  '  }',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {',
  '    public int cb;',
  '    public string lpReserved, lpDesktop, lpTitle;',
  '    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute;',
  '    public uint dwFlags;',
  '    public short wShowWindow, cbReserved2;',
  '    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;',
  '  }',
  '  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION {',
  '    public IntPtr hProcess, hThread;',
  '    public uint dwProcessId, dwThreadId;',
  '  }',
  '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  static extern IntPtr CreateJobObject(IntPtr attr, string name);',
  '  [DllImport("kernel32.dll", SetLastError = true)]',
  '  static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, uint len);',
  '  [DllImport("kernel32.dll", SetLastError = true)]',
  '  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);',
  '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta,',
  '    bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si,',
  '    out PROCESS_INFORMATION pi);',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int n);',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr t);',
  '  [DllImport("kernel32.dll", SetLastError = true)]',
  '  static extern uint WaitForSingleObject(IntPtr h, uint ms);',
  '  [DllImport("kernel32.dll", SetLastError = true)]',
  '  static extern bool GetExitCodeProcess(IntPtr h, out uint code);',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);',
  '  public static int Run(string cmdLine, string cwd) {',
  '    IntPtr job = CreateJobObject(IntPtr.Zero, null);',
  '    if (job == IntPtr.Zero)',
  '      throw new Exception("CreateJobObject: " + Marshal.GetLastWin32Error());',
  '    var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();',
  '    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;',
  '    int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));',
  '    IntPtr ptr = Marshal.AllocHGlobal(len);',
  '    try {',
  '      Marshal.StructureToPtr(info, ptr, false);',
  '      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)len))',
  '        throw new Exception("SetInformationJobObject: " + Marshal.GetLastWin32Error());',
  '    } finally { Marshal.FreeHGlobal(ptr); }',
  '    var si = new STARTUPINFO();',
  '    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));',
  '    si.dwFlags = STARTF_USESTDHANDLES;',
  '    si.hStdInput = GetStdHandle(-10);',
  '    si.hStdOutput = GetStdHandle(-11);',
  '    si.hStdError = GetStdHandle(-12);',
  '    PROCESS_INFORMATION pi;',
  '    var sb = new StringBuilder(cmdLine);',
  '    if (!CreateProcess(null, sb, IntPtr.Zero, IntPtr.Zero, true,',
  '        CREATE_SUSPENDED | CREATE_NO_WINDOW, IntPtr.Zero, cwd, ref si, out pi)) {',
  '      CloseHandle(job);',
  '      throw new Exception("CreateProcess: " + Marshal.GetLastWin32Error());',
  '    }',
  '    try {',
  '      if (!AssignProcessToJobObject(job, pi.hProcess))',
  '        throw new Exception("AssignProcessToJobObject: " + Marshal.GetLastWin32Error());',
  '      if (ResumeThread(pi.hThread) == 0xFFFFFFFF)',
  '        throw new Exception("ResumeThread: " + Marshal.GetLastWin32Error());',
  '      WaitForSingleObject(pi.hProcess, INFINITE);',
  '      uint code = 1; GetExitCodeProcess(pi.hProcess, out code); return (int)code;',
  '    } finally {',
  '      CloseHandle(pi.hThread); CloseHandle(pi.hProcess); CloseHandle(job);',
  '    }',
  '  }',
  '}',
  "'@",
  'exit ([CospanJobObjectRunner]::Run($env:JOB_CMDLINE, $env:JOB_CWD))',
].join('\r\n');

function runCospanInKillOnCloseJob(psScriptPath, args, { cwd, env }) {
  const cmdLine = [process.execPath, COSPAN_BIN, ...args].map(quoteWin32Arg).join(' ');
  const r = spawnSync(
    'powershell',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', psScriptPath],
    {
      cwd,
      env: { ...env, JOB_CMDLINE: cmdLine, JOB_CWD: cwd },
      encoding: 'utf8',
      windowsHide: true,
    }
  );
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

test(
  'win32 KILL_ON_JOB_CLOSE: split send+wait crashes (#21), while --wait settles cleanly',
  WIN_ONLY,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-win-jobobj-'));
    try {
      const repo = makeTempGitRepo(root);
      const home = path.join(root, 'cospan-home');
      fs.mkdirSync(home, { recursive: true });
      const psScript = path.join(root, 'run-in-job.ps1');
      fs.writeFileSync(psScript, JOB_OBJECT_RUNNER_PS1, 'utf8');
      const baseEnv = buildChildEnv({
        CODEX_BIN: FAKE_FILES.codex,
        COSPAN_HOME: home,
        COSPAN_CONFIG_DIR: home,
        COSPAN_NO_UPDATE_CHECK: '1',
      });

      // 1. Before (#21 reproduction): split `send` exits -> Job Object kills detached `_worker`.
      const splitSend = runCospanInKillOnCloseJob(
        psScript,
        ['send', '--to', 'codex', '--json', '--prompt', 'Split send crashes under Job Object'],
        { cwd: repo, env: { ...baseEnv, FAKE_CODEX_HANG: '1' } }
      );
      assert.equal(splitSend.code, 0, `splitSend failed: ${splitSend.stderr}\n${splitSend.stdout}`);
      const splitJobId = JSON.parse(splitSend.stdout).job_id;
      const splitWait = runCospan(['wait', splitJobId, '--timeout', '5s'], {
        cwd: repo,
        env: baseEnv,
      });
      assert.equal(splitWait.code, 3, `expected crashed exit 3:\n${splitWait.stdout}`);
      assert.match(splitWait.stdout, /"status":\s*"crashed"/);

      // 2. After: `send --wait` keeps the Job Object alive until the worker finishes cleanly.
      const singleSend = runCospanInKillOnCloseJob(
        psScript,
        ['send', '--to', 'codex', '--wait', '--prompt', 'Single command survives Job Object'],
        { cwd: repo, env: { ...baseEnv, FAKE_CODEX_DELAY_MS: '400' } }
      );
      assert.equal(
        singleSend.code,
        0,
        `send --wait failed (${singleSend.code}):\n${singleSend.stderr}\n${singleSend.stdout}`
      );
      const okJobId = /\[cospan\] job (codex-[^\s]+) started/.exec(singleSend.stderr)?.[1];
      assert.ok(okJobId, `expected startup line on stderr, got: ${singleSend.stderr}`);
      assert.match(singleSend.stdout, /status=done/);
      assert.match(singleSend.stdout, /Single command survives Job Object/);

      // 3. `continue --wait` also settles inside the same KILL_ON_JOB_CLOSE Job Object.
      const contWait = runCospanInKillOnCloseJob(
        psScript,
        ['continue', '--id', okJobId, '--wait', '--prompt', 'Follow-up survives Job Object'],
        { cwd: repo, env: baseEnv }
      );
      assert.equal(contWait.code, 0, `continue --wait failed: ${contWait.stderr}`);
      assert.match(contWait.stdout, /resumed=true/);
      assert.match(contWait.stdout, /Follow-up survives Job Object/);

      // 4. Hard timeout settles to attention (exit 5) inside the Job Object without crashing.
      const timeoutWait = runCospanInKillOnCloseJob(
        psScript,
        ['send', '--to', 'codex', '--wait', '--timeout', '1s', '--prompt', 'Timeout under Job'],
        { cwd: repo, env: { ...baseEnv, FAKE_CODEX_HANG: '1' } }
      );
      assert.equal(
        timeoutWait.code,
        5,
        `expected exit 5 (${timeoutWait.code}):\n${timeoutWait.stderr}\n${timeoutWait.stdout}`
      );
      assert.match(timeoutWait.stdout, /status=attention/);
    } finally {
      rmTree(root);
    }
  }
);
