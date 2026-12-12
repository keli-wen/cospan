import fs from 'node:fs';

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
