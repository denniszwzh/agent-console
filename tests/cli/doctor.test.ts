import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultDoctorDeps,
  doctorExitCode,
  formatChecks,
  runDoctor,
  type Check,
  type CheckId,
  type DoctorDeps,
} from '../../src/cli/doctor.js';
import { codexHookCommands, hookCommands, hookScript, CODEX_TRUST_NOTICE } from '../../src/cli/install.js';
import type { HookCommand } from '../../src/server/hook-launcher.js';
import { launcherContent, launcherPath } from '../../src/server/hook-launcher.js';
import type { RunHook } from '../../src/cli/launcher-check.js';
import type { AutostartEnv } from '../../src/cli/autostart.js';
import type { Exec } from '../../src/cli/platform.js';
import { loadOrCreateCert } from '../../src/server/remote/tls.js';
import { resolveRemoteConfig } from '../../src/server/remote/config.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-doctor-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  presentScripts = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const IDS: CheckId[] = ['platform', 'node', 'claude-cli', 'codex-cli', 'claude-hooks', 'codex-hooks', 'codex-trust', 'hook-launcher', 'server', 'file-preview', 'remote-config', 'remote-password', 'remote-cert', 'firewall', 'autostart'];

/** Answers every probe with success; `where` and `--version` describe a Claude Code of this version. */
const claudeVersion = (version: string): Exec => async (cmd, args) => ({
  code: 0,
  stdout: cmd.endsWith('where.exe') ? 'C:\\bin\\claude.exe\r\n' : args.includes('--version') ? `${version} (Claude Code)\n` : '',
  stderr: '',
});
const hasBoth = claudeVersion('2.1.300');

const runsFine: RunHook = async (_file, _args, stdin) => ({
  code: 0,
  stdout: JSON.stringify({ node: '/n/node', version: '24.1.0', sha256: createHash('sha256').update(stdin).digest('hex') }),
  stderr: '',
});

/** The commands install writes for these dependencies. */
const envOf = (d: DoctorDeps) => ({ windows: d.platform === 'windows', dataDir: d.dataDir });

function writeLauncher(d: DoctorDeps) {
  const windows = d.platform === 'windows';
  const file = launcherPath(d.dataDir, windows);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, launcherContent([process.execPath], windows));
}

function group(hook: HookCommand) {
  return [{ hooks: [{ type: 'command', ...hook }] }];
}

function writeClaudeHooks(file: string, cmds: object) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hooks: Object.fromEntries(Object.entries(cmds).map(([k, v]) => [k, group(v)])) }));
}

/** Makes hook scripts look present without writing into src/. */
let presentScripts: Set<string> | null = null;
function touchScripts(...names: string[]) {
  if (!presentScripts) {
    const scripts = (presentScripts = new Set<string>());
    const real = fs.existsSync.bind(fs);
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => scripts.has(path.normalize(String(p))) || real(p));
  }
  for (const n of names) presentScripts.add(path.normalize(hookScript(n)));
}
const CLAUDE_SCRIPTS = ['claude-stop.js', 'claude-prompt.js'];
const CODEX_SCRIPTS = ['codex-stop.js', 'codex-activity.js'];

/** Installs valid Claude hooks so that a stopped server is the only thing left to do. */
function withClaudeHooks(d: DoctorDeps): DoctorDeps {
  const c = hookCommands(envOf(d));
  touchScripts(...CLAUDE_SCRIPTS);
  writeClaudeHooks(d.targets.claudeSettings, c);
  writeLauncher(d);
  return d;
}

function deps(over: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    platform: 'windows',
    nodeVersion: '22.12.0',
    exec: hasBoth,
    targets: { claudeSettings: path.join(tmp, 'claude', 'settings.json'), codexDir: path.join(tmp, 'codex') },
    configFile: path.join(tmp, 'data', 'config.json'),
    authExists: () => false,
    certDir: path.join(tmp, 'data', 'tls'),
    probeServer: async () => true,
    autostart: {
      platform: 'windows',
      nodePath: 'C:\\node\\node.exe',
      mainJs: 'C:\\repo\\dist\\cli\\main.js',
      startupDir: path.join(tmp, 'startup'),
      systemdUserDir: path.join(tmp, 'systemd'),
      serviceEnv: { PATH: '' },
      exec: hasBoth,
    } satisfies AutostartEnv,
    now: () => new Date(),
    dataDir: path.join(tmp, 'data'),
    runHook: runsFine,
    ...over,
  };
}

function writeConfig(d: DoctorDeps, cfg: unknown | string) {
  fs.mkdirSync(path.dirname(d.configFile), { recursive: true });
  fs.writeFileSync(d.configFile, typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
}

const get = (checks: Check[], id: CheckId) => checks.find((c) => c.id === id)!;

describe('runDoctor', () => {
  it('returns every check exactly once, in order', async () => {
    expect((await runDoctor(deps())).map((c) => c.id)).toEqual(IDS);
  });

  it('a fresh local-only install exits 0 while the server is stopped', async () => {
    const checks = await runDoctor(withClaudeHooks(deps({ probeServer: async () => false })));
    expect(get(checks, 'server').status).toBe('action-needed');
    expect(get(checks, 'server').fix).toBe('agent-console');
    expect(doctorExitCode(checks)).toBe(0);
  });

  it.each(['20.19.0', '22.11.0'])('reports Node.js %s as too old', async (nodeVersion) => {
    const checks = await runDoctor(deps({ nodeVersion }));
    expect(get(checks, 'node')).toEqual({
      id: 'node',
      status: 'error',
      message: `Node.js ${nodeVersion} is too old; Agent Console needs 22.12 or newer`,
      fix: 'install Node.js 22.12 or newer',
    });
    expect(doctorExitCode(checks)).toBe(1);
  });

  it.each(['22.12.0', '23.0.0', '24.1.0'])('accepts Node.js %s', async (nodeVersion) => {
    expect(get(await runDoctor(deps({ nodeVersion })), 'node')).toEqual({ id: 'node', status: 'ok', message: `Node.js ${nodeVersion}` });
  });

  it('skips a missing CLI, and reports missing when neither is installed', async () => {
    const only = (name: string): Exec => async (cmd, args) => ({ code: [cmd, ...args].includes(name) ? 0 : 1, stdout: '', stderr: '' });
    const noCodex = await runDoctor(deps({ exec: only('claude') }));
    expect(get(noCodex, 'codex-cli')).toMatchObject({ status: 'skipped', message: 'not installed' });
    const none = await runDoctor(deps({ exec: only('nothing') }));
    expect(get(none, 'claude-cli').status).toBe('missing');
    expect(get(none, 'claude-hooks').status).toBe('skipped');
    expect(doctorExitCode(none)).toBe(1);
  });

  it('accepts installed hooks whose scripts exist, and asks Codex users to trust them', async () => {
    const d = deps();
    const c = hookCommands(envOf(d));
    const x = codexHookCommands(envOf(d));
    touchScripts(...CLAUDE_SCRIPTS, ...CODEX_SCRIPTS);
    writeClaudeHooks(d.targets.claudeSettings, c);
    writeClaudeHooks(path.join(d.targets.codexDir, 'hooks.json'), x);
    const checks = await runDoctor(d);
    expect(get(checks, 'claude-hooks').status).toBe('ok');
    expect(get(checks, 'codex-hooks').status).toBe('ok');
    expect(get(checks, 'codex-trust')).toMatchObject({ status: 'action-needed', message: CODEX_TRUST_NOTICE });
  });

  it('hooks pointing at a moved folder count as missing', async () => {
    const d = deps();
    writeClaudeHooks(d.targets.claudeSettings, {
      Stop: { command: 'node "D:/old/agent-console/dist/hooks/claude-stop.js" --agent-console-hook' },
      UserPromptSubmit: { command: 'node "D:/old/agent-console/dist/hooks/claude-prompt.js" --agent-console-hook' },
    });
    const c = get(await runDoctor(d), 'claude-hooks');
    expect(c).toMatchObject({ status: 'missing', fix: 'agent-console install' });
  });

  it('hooks whose script files are missing ask for a build', async () => {
    const d = deps();
    const c = hookCommands(envOf(d));
    const x = codexHookCommands(envOf(d));
    writeClaudeHooks(d.targets.claudeSettings, c);
    writeClaudeHooks(path.join(d.targets.codexDir, 'hooks.json'), x);
    const checks = await runDoctor(d);
    expect(get(checks, 'claude-hooks')).toMatchObject({ status: 'missing', fix: 'npm run build' });
    expect(get(checks, 'codex-hooks')).toMatchObject({ status: 'missing', fix: 'npm run build' });
    expect(get(checks, 'codex-trust').status).toBe('skipped');
  });

  const oldCommands = (scripts: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(scripts).map(([ev, s]) => [ev, { command: `node "D:/x/agent-console/dist/hooks/${s}" --agent-console-hook` }]),
    );
  const OLD_CLAUDE = oldCommands({ Stop: 'claude-stop.js', UserPromptSubmit: 'claude-prompt.js' });
  const OLD_CODEX = oldCommands({ Stop: 'codex-stop.js', UserPromptSubmit: 'codex-activity.js', Interrupt: 'codex-activity.js' });

  it('tells old commands apart from hooks that are not there', async () => {
    const d = deps();
    writeClaudeHooks(d.targets.claudeSettings, OLD_CLAUDE);
    writeClaudeHooks(path.join(d.targets.codexDir, 'hooks.json'), OLD_CODEX);
    const checks = await runDoctor(d);
    for (const [id, name] of [['claude-hooks', 'Claude'], ['codex-hooks', 'Codex']] as const) {
      expect(get(checks, id)).toEqual({
        id,
        status: 'missing',
        message: `${name} hooks use the old command, which needs Node.js on the client's PATH`,
        fix: 'agent-console install',
      });
    }
    expect(get(checks, 'hook-launcher')).toMatchObject({ status: 'skipped', message: 'no hooks of this installation use the launcher' });
  });

  it.each([
    ['claude-hooks', 'Claude', OLD_CLAUDE],
    ['codex-hooks', 'Codex', OLD_CODEX],
  ] as const)('reports an old command left beside the new one (%s)', async (id, name, old) => {
    const d = withClaudeHooks(deps());
    touchScripts(...CODEX_SCRIPTS);
    const file = id === 'claude-hooks' ? d.targets.claudeSettings : path.join(d.targets.codexDir, 'hooks.json');
    const fresh = id === 'claude-hooks' ? hookCommands(envOf(d)) : codexHookCommands(envOf(d));
    writeClaudeHooks(file, fresh);
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    settings.hooks.Stop.push(...group((old as Record<string, HookCommand>).Stop!));
    fs.writeFileSync(file, JSON.stringify(settings));
    const checks = await runDoctor(d);
    expect(get(checks, id)).toEqual({
      id,
      status: 'missing',
      message: `${name} hooks use the old command, which needs Node.js on the client's PATH`,
      fix: 'agent-console install',
    });
    // The new hooks are there, so Codex still has to trust them.
    if (id === 'codex-hooks') expect(get(checks, 'codex-trust').status).toBe('action-needed');
  });

  it('names the reason instead of install when Claude Code is too old for new hooks', async () => {
    const d = deps({ exec: claudeVersion('2.1.100') });
    writeClaudeHooks(d.targets.claudeSettings, OLD_CLAUDE);
    writeClaudeHooks(path.join(d.targets.codexDir, 'hooks.json'), OLD_CODEX);
    const checks = await runDoctor(d);
    const claude = get(checks, 'claude-hooks');
    expect(claude.message).toBe(
      'Claude hooks cannot be installed: Claude Code 2.1.100 is too old; update it to 2.1.139 or newer, then run agent-console install again.',
    );
    expect(claude).not.toHaveProperty('fix');
    // Codex does not care about the Claude Code version.
    expect(get(checks, 'codex-hooks').fix).toBe('agent-console install');
  });

  it('names a path problem instead of install', async () => {
    const d = deps({ dataDir: path.join(tmp, 'a%b') });
    writeClaudeHooks(d.targets.claudeSettings, OLD_CLAUDE);
    writeClaudeHooks(path.join(d.targets.codexDir, 'hooks.json'), OLD_CODEX);
    const checks = await runDoctor(d);
    for (const [id, name] of [['claude-hooks', 'Claude'], ['codex-hooks', 'Codex']] as const) {
      expect(get(checks, id).message).toBe(
        `${name} hooks cannot be installed: the path ${launcherPath(d.dataDir, true)} contains characters that Windows shells cannot pass on (%). Move the folder, or set AGENT_CONSOLE_HOME to another one.`,
      );
      expect(get(checks, id)).not.toHaveProperty('fix');
    }
  });

  it('new hooks on a Claude Code that ignores them need action', async () => {
    const d = withClaudeHooks(deps({ exec: claudeVersion('2.1.100') }));
    expect(get(await runDoctor(d), 'claude-hooks')).toEqual({
      id: 'claude-hooks',
      status: 'action-needed',
      message: 'Claude Code 2.1.100 ignores these hooks; update it to 2.1.139 or newer',
    });
    // Other systems run the command without `args`, so the version does not matter there.
    const linux = withClaudeHooks(deps({ platform: 'linux', exec: claudeVersion('2.1.100') }));
    expect(get(await runDoctor(linux), 'claude-hooks').status).toBe('ok');
  });

  it('tests the launcher for installed hooks and writes nothing', async () => {
    const d = withClaudeHooks(deps());
    const snapshot = () =>
      (fs.readdirSync(tmp, { recursive: true }) as string[]).sort().map((f) => [f, fs.statSync(path.join(tmp, f)).mtimeMs]);
    const before = snapshot();
    const runHook = vi.fn(runsFine);
    expect(get(await runDoctor({ ...d, runHook }), 'hook-launcher')).toMatchObject({ status: 'ok' });
    expect(runHook).toHaveBeenCalledTimes(1);
    expect(snapshot()).toEqual(before);
  });

  it('a missing launcher makes doctor fail', async () => {
    const d = withClaudeHooks(deps());
    fs.rmSync(launcherPath(d.dataDir, true));
    const checks = await runDoctor(d);
    expect(get(checks, 'hook-launcher')).toMatchObject({ status: 'missing', fix: 'agent-console install' });
    expect(doctorExitCode(checks)).toBe(1);
  });

  it('a broken settings.json is an error; a missing Codex dir is skipped', async () => {
    const d = deps();
    fs.mkdirSync(path.dirname(d.targets.claudeSettings), { recursive: true });
    fs.writeFileSync(d.targets.claudeSettings, '{bad');
    const checks = await runDoctor(d);
    expect(get(checks, 'claude-hooks').status).toBe('error');
    expect(get(checks, 'codex-hooks').status).toBe('skipped');
  });

  it('reports the file preview mode', async () => {
    const d = deps();
    expect(get(await runDoctor(d), 'file-preview')).toEqual({
      id: 'file-preview',
      status: 'ok',
      message: 'file previews: relaxed (default); only key secret files are blocked',
    });
    writeConfig(d, { filePreview: 'relaxed' });
    expect(get(await runDoctor(d), 'file-preview')).toMatchObject({ status: 'ok', message: 'file previews: relaxed; only key secret files are blocked' });
    writeConfig(d, { filePreview: 'strict' });
    expect(get(await runDoctor(d), 'file-preview')).toMatchObject({ status: 'ok', message: 'file previews: strict' });
    writeConfig(d, { filePreview: 'Relaxed' });
    expect(get(await runDoctor(d), 'file-preview')).toMatchObject({
      status: 'action-needed',
      message: 'filePreview must be "relaxed" or "strict"; using "strict"',
    });
    writeConfig(d, '{ not json');
    expect(get(await runDoctor(d), 'file-preview')).toMatchObject({
      status: 'error',
      message: 'config.json cannot be parsed, so the server uses default settings with strict file previews',
    });
  });

  it('remote disabled skips the remote checks', async () => {
    const d = deps();
    writeConfig(d, {});
    const checks = await runDoctor(d);
    for (const id of ['remote-config', 'remote-password', 'remote-cert', 'firewall'] as const) expect(get(checks, id).status).toBe('skipped');
  });

  it('a malformed config.json is an error, not "skipped"', async () => {
    const d = deps();
    writeConfig(d, '\uFEFF{"remote":{}}');
    const bom = get(await runDoctor(d), 'remote-config');
    expect(bom.status).toBe('error');
    expect(bom.message).toContain('byte order mark');
    writeConfig(d, '{bad');
    const bad = get(await runDoctor(d), 'remote-config');
    expect(bad.status).toBe('error');
    expect(bad.message).not.toContain('byte order mark');
  });

  it('an invalid remote block or a clashing port is an error and exit code 1', async () => {
    const d = deps();
    writeConfig(d, { remote: { enabled: true, hostnames: [] } });
    let checks = await runDoctor(d);
    expect(get(checks, 'remote-config').status).toBe('error');
    expect(doctorExitCode(checks)).toBe(1);
    writeConfig(d, { port: 4318, remote: { enabled: true, hostnames: ['a'] } });
    checks = await runDoctor(d);
    expect(get(checks, 'remote-config')).toMatchObject({ status: 'error', message: 'remote.port must differ from port' });
    expect(doctorExitCode(checks)).toBe(1);
  });

  async function remoteDeps(hostnames: string[], certHosts: string[] | null, over: Partial<DoctorDeps> = {}) {
    const d = deps(over);
    writeConfig(d, { remote: { enabled: true, hostnames } });
    if (certHosts) {
      const r = resolveRemoteConfig({ enabled: true, hostnames: certHosts });
      if (r.status !== 'ok') throw new Error('bad test config');
      await loadOrCreateCert(r.config, { dir: d.certDir });
    }
    return d;
  }

  it('reports a healthy remote setup', async () => {
    const d = await remoteDeps(['a.test'], ['a.test'], {
      authExists: () => true,
      exec: async (_c, args) => ({ code: 0, stdout: args.join(' ').includes('Get-NetFirewallRule') ? 'open' : '', stderr: '' }),
    });
    const checks = await runDoctor(d);
    expect(get(checks, 'remote-config').message).toContain('https://a.test:4318/');
    expect(get(checks, 'remote-password').status).toBe('ok');
    expect(get(checks, 'remote-cert').status).toBe('ok');
    expect(get(checks, 'remote-cert').message).toMatch(/SHA-256 [0-9A-F:]+/);
    expect(get(checks, 'firewall').status).toBe('ok');
  });

  it('a missing password, certificate or firewall rule is reported with a fix', async () => {
    const d = await remoteDeps(['a.test'], null, {
      exec: async (_c, args) => ({ code: 0, stdout: args.join(' ').includes('Get-NetFirewallRule') ? 'needed' : '', stderr: '' }),
    });
    const checks = await runDoctor(d);
    expect(get(checks, 'remote-password')).toMatchObject({ status: 'missing', fix: 'agent-console set-password' });
    expect(get(checks, 'remote-cert').status).toBe('missing');
    expect(get(checks, 'firewall')).toMatchObject({ status: 'action-needed' });
    expect(get(checks, 'firewall').fix).toContain('New-NetFirewallRule');
    expect(get(checks, 'firewall').message).toContain('Block rules');
  });

  it('an unknown firewall state is reported as unknown', async () => {
    const d = await remoteDeps(['a.test'], ['a.test'], { exec: async () => ({ code: 1, stdout: '', stderr: '' }) });
    expect(get(await runDoctor(d), 'firewall').status).toBe('unknown');
  });

  it('an active ufw is reported as unknown with the sudo command, not as closed', async () => {
    const ufwConf = path.join(tmp, 'ufw.conf');
    fs.writeFileSync(ufwConf, 'ENABLED=yes\n');
    const d = await remoteDeps(['a.test'], ['a.test'], { platform: 'linux', ufwConf });
    const fw = get(await runDoctor(d), 'firewall');
    expect(fw.status).toBe('unknown');
    expect(fw.message).toContain('ufw is active; its rules cannot be read without sudo');
    expect(fw.message).not.toContain('is not open');
    expect(fw.fix).toBe('sudo ufw allow 4318/tcp');
  });

  it('a certificate whose SAN set differs needs action', async () => {
    const d = await remoteDeps(['a'], ['a', 'b']);
    expect(get(await runDoctor(d), 'remote-cert').status).toBe('action-needed');
  });

  it('a certificate close to expiry needs action', async () => {
    const d = await remoteDeps(['a'], ['a'], { now: () => new Date(Date.now() + 720 * 24 * 3600 * 1000) });
    expect(get(await runDoctor(d), 'remote-cert').status).toBe('action-needed');
  });

  it('own certFile counts as ok without reading anything', async () => {
    const d = deps();
    writeConfig(d, { remote: { enabled: true, hostnames: ['a'], certFile: 'x.pem', keyFile: 'y.pem' } });
    expect(get(await runDoctor(d), 'remote-cert')).toMatchObject({ status: 'ok', message: 'using your own certificate' });
  });

  it('never reads auth.json', async () => {
    const d = await remoteDeps(['a'], ['a']);
    fs.writeFileSync(path.join(path.dirname(d.configFile), 'auth.json'), 'garbage');
    const spy = vi.spyOn(fs, 'readFileSync');
    d.authExists = () => true;
    const c = get(await runDoctor(d), 'remote-password');
    expect(c).toMatchObject({ status: 'ok', message: 'exists (content not checked)' });
    expect(spy.mock.calls.some(([p]) => String(p).endsWith('auth.json'))).toBe(false);
  });

  it('an outdated start-at-login entry needs action', async () => {
    const d = deps({ exec: async (_c, args) => ({ code: 0, stdout: args.join(' ').includes('AC_LNK') ? 'False' : '', stderr: '' }) });
    fs.mkdirSync(d.autostart.startupDir, { recursive: true });
    fs.writeFileSync(path.join(d.autostart.startupDir, 'Agent Console.lnk'), '');
    d.autostart.exec = async () => ({ code: 0, stdout: 'False', stderr: '' });
    expect(get(await runDoctor(d), 'autostart')).toMatchObject({ status: 'action-needed', fix: 'agent-console setup --autostart' });
  });

  it('a start-at-login entry that is absent is skipped', async () => {
    expect(get(await runDoctor(deps()), 'autostart')).toMatchObject({ status: 'skipped', message: 'not set up (optional)' });
  });

  it('WSL marks remote access as unsupported', async () => {
    const d = withClaudeHooks(deps({ platform: 'wsl' }));
    writeConfig(d, { remote: { enabled: true, hostnames: ['a'] } });
    const checks = await runDoctor(d);
    expect(get(checks, 'platform').message).toContain('not supported under WSL');
    expect(get(checks, 'remote-config').status).toBe('action-needed');
    expect(get(checks, 'autostart').status).toBe('skipped');
    expect(doctorExitCode(checks)).toBe(0);
  });

  it('creates no folders', async () => {
    const missing = path.join(tmp, 'never');
    const prev = process.env.AGENT_CONSOLE_HOME;
    process.env.AGENT_CONSOLE_HOME = missing;
    try {
      const targets = { claudeSettings: path.join(tmp, 'none.json'), codexDir: path.join(tmp, 'none') };
      await runDoctor({ ...defaultDoctorDeps(), targets, exec: hasBoth, runHook: runsFine });
    } finally {
      if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
      else process.env.AGENT_CONSOLE_HOME = prev;
    }
    expect(fs.existsSync(missing)).toBe(false);
  });

  it('--json shape and text format', async () => {
    const checks = await runDoctor(deps({ probeServer: async () => false }));
    const parsed = JSON.parse(JSON.stringify({ checks })) as { checks: Check[] };
    expect(parsed.checks).toHaveLength(15);
    for (const c of parsed.checks) {
      expect(typeof c.id).toBe('string');
      expect(typeof c.status).toBe('string');
      expect(typeof c.message).toBe('string');
    }
    expect(parsed.checks.find((c) => c.id === 'platform')).not.toHaveProperty('fix');
    const text = formatChecks(checks);
    expect(text).toContain('[ok] platform');
    expect(text).toContain('[action] server');
    expect(text).toMatch(/\n    fix: agent-console/);
  });
});
