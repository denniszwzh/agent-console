import fs from 'node:fs';
import path from 'node:path';
import { afterAll } from 'vitest';

// Every test file gets its own throwaway home, so no test can touch the real one.
// Created synchronously at module load so the variables are set before test files import code.
// It lives under node_modules/.cache, not the temp folder: resolveReadableFile switches its temp-folder exemption
// off when the home folder is inside the temp folder, and tests rely on writing their fixtures to the temp folder.
const cache = path.join(process.cwd(), 'node_modules', '.cache');
fs.mkdirSync(cache, { recursive: true });
const root = fs.mkdtempSync(path.join(cache, 'agent-console-test-home-'));
const sub = (name: string): string => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const home = sub('home');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.APPDATA = sub('appdata');
process.env.XDG_CONFIG_HOME = sub('xdg-config');
process.env.AGENT_CONSOLE_HOME = sub('agent-console');
process.env.CODEX_HOME = sub('codex');
// Falls back to the throwaway home above.
delete process.env.CLAUDE_CONFIG_DIR;

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
