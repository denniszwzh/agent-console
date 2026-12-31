import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runHookDeliveryDiagnostic } from '../../src/cli/hook-delivery-check.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-console-hook-diag-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('runHookDeliveryDiagnostic', () => {
  it('reports missing config file without attempting execution', async () => {
    const dir = createTempDir();
    const res = await runHookDeliveryDiagnostic({
      configPath: join(dir, 'missing-config.json'),
      hookScript: 'node',
    });

    expect(res.configExists).toBe(false);
    expect(res.executableResolved).toBe(false);
    expect(res.hookLaunched).toBe(false);
    expect(res.syntheticEventDelivered).toBe(false);
    expect(res.runningClientVerified).toBe(false);
  });

  it('reports unresolved executable cleanly', async () => {
    const dir = createTempDir();
    const configPath = join(dir, 'hooks.json');
    writeFileSync(configPath, '{}', 'utf8');

    const res = await runHookDeliveryDiagnostic({
      configPath,
      hookScript: join(dir, 'nonexistent-hook.sh'),
    });

    expect(res.configExists).toBe(true);
    expect(res.executableResolved).toBe(false);
    expect(res.hookLaunched).toBe(false);
    expect(res.syntheticEventDelivered).toBe(false);
    expect(res.runningClientVerified).toBe(false);
  });

  it('verifies hook launch and synthetic event receipt against isolated endpoint', async () => {
    const dir = createTempDir();
    const configPath = join(dir, 'hooks.json');
    const scriptPath = join(dir, 'emit-hook.mjs');
    writeFileSync(configPath, '{}', 'utf8');
    writeFileSync(
      scriptPath,
      `#!/usr/bin/env node
const url = process.env.AGENT_CONSOLE_DIAGNOSTIC_URL;
const eventId = process.env.AGENT_CONSOLE_DIAGNOSTIC_EVENT_ID;
const res = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ eventId, type: 'synthetic-diagnostic' }),
});
process.exit(res.ok ? 0 : 1);
`,
      'utf8',
    );
    chmodSync(scriptPath, 0o755);

    const res = await runHookDeliveryDiagnostic({
      configPath,
      hookScript: scriptPath,
      timeoutMs: 5000,
    });

    expect(res.configExists).toBe(true);
    expect(res.executableResolved).toBe(true);
    expect(res.resolvedPath).toBe(scriptPath);
    expect(res.hookLaunched).toBe(true);
    expect(res.syntheticEventDelivered).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.disposableEventId).toMatch(/^diag-/);
    expect(res.runningClientVerified).toBe(false);
    expect(res.environmentNote).toContain('already-running client');
  });

  it('distinguishes clean hook launch from missing synthetic event delivery', async () => {
    const dir = createTempDir();
    const scriptPath = join(dir, 'noop-hook.sh');
    writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n', 'utf8');
    chmodSync(scriptPath, 0o755);

    const res = await runHookDeliveryDiagnostic({
      hookScript: scriptPath,
      timeoutMs: 3000,
    });

    expect(res.configExists).toBe(true);
    expect(res.executableResolved).toBe(true);
    expect(res.hookLaunched).toBe(true);
    expect(res.syntheticEventDelivered).toBe(false);
    expect(res.exitCode).toBe(0);
    expect(res.runningClientVerified).toBe(false);
  });

  it('enforces bounded timeout when hook hangs', async () => {
    const dir = createTempDir();
    const scriptPath = join(dir, 'slow-hook.sh');
    writeFileSync(scriptPath, '#!/bin/sh\nsleep 5\n', 'utf8');
    chmodSync(scriptPath, 0o755);

    const res = await runHookDeliveryDiagnostic({
      hookScript: scriptPath,
      timeoutMs: 150,
    });

    expect(res.executableResolved).toBe(true);
    expect(res.hookLaunched).toBe(false);
    expect(res.syntheticEventDelivered).toBe(false);
    expect(res.message).toContain('timed out');
  });
});
