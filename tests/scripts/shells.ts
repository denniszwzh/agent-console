import fs from 'node:fs';
import path from 'node:path';

// Shell detection shared by the script tests. A test whose shell is not found is skipped.

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** First `name` on PATH (with `.exe` on Windows), or null. */
function onPath(name: string): string | null {
  const exts = process.platform === 'win32' ? ['.exe', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      if (isFile(p)) return p;
    }
  }
  return null;
}

/** PowerShell 7 (`pwsh`) on PATH, or null. */
export function findPwsh(): string | null {
  return onPath('pwsh');
}

/** Windows PowerShell 5.1 (`powershell.exe`); null on other platforms. */
export function findWindowsPowerShell(): string | null {
  if (process.platform !== 'win32') return null;
  const p = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return isFile(p) ? p : null;
}

/**
 * bash for running the client script. On Windows only AC_TEST_BASH (for example Git Bash) is used, never `bash` on
 * PATH, which may be WSL's System32\bash.exe and would run the script inside a different system.
 */
export function findBash(): string | null {
  if (process.platform === 'win32') {
    const p = process.env.AC_TEST_BASH;
    return p && isFile(p) ? p : null;
  }
  return onPath('bash');
}
