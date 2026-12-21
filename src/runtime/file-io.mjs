import fs from 'node:fs';
import path from 'node:path';

let outputTempSeq = 0;

export const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);

export const TRANSIENT = ['EPERM', 'EBUSY', 'EACCES'];

/** Atomic replace that survives Windows sharing violations. */
export function replaceFile(tmp, file) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (error) {
      if (!TRANSIENT.includes(error.code) || attempt >= 50) throw error;
      pause();
    }
  }
}

/** Read a file that a concurrent writer may be replacing right now. */
export function readTextRetry(file) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (!TRANSIENT.includes(error.code) || attempt >= 50) throw error;
      pause();
    }
  }
}

function statOutputNode(target, raw) {
  try {
    return fs.statSync(target);
  } catch (error) {
    if (error?.code === 'ENOTDIR') {
      throw new Error(`--output path "${raw}" has a non-directory parent`, { cause: error });
    }
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** Validate that an explicit --output path can refer to a regular file before running work. */
export function assertWritableOutputPath(filePath) {
  const raw = String(filePath ?? '');
  if (!raw.trim()) throw new Error('--output requires a non-empty file path');
  if (/[\\/]$/.test(raw)) {
    throw new Error(`--output path "${raw}" ends with a directory separator; pass a file path`);
  }
  const target = path.resolve(raw);
  const targetStat = statOutputNode(target, raw);
  if (targetStat) {
    if (targetStat.isDirectory()) {
      throw new Error(`--output path "${raw}" is an existing directory; pass a file path`);
    }
    return target;
  }
  for (let cursor = path.dirname(target); ;) {
    const stat = statOutputNode(cursor, raw);
    if (stat) {
      if (!stat.isDirectory()) {
        throw new Error(`--output parent "${cursor}" is not a directory`);
      }
      return target;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return target;
    cursor = parent;
  }
}

/** Atomically write UTF-8 content (no BOM), creating missing parent directories. */
export function writeOutputFile(filePath, content) {
  const target = path.resolve(filePath);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(target)}.${process.pid}.${Date.now()}.${outputTempSeq++}.tmp`
  );
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    replaceFile(tmp, target);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw error;
  }
  return { path: target, bytes: Buffer.byteLength(content, 'utf8') };
}
