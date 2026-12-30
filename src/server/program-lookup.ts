/**
 * On Windows a program started by its bare name (`claude`, `codex`, `git`) is looked for in the folder it is to run
 * in before `PATH`, so a `claude.exe` in a project folder would answer that project's questions. Windows leaves that
 * folder out when this variable is set. It must be set in this process: Node.js reads its own environment, not the
 * `env` given to the child. The children inherit it.
 */
export function usePathOnlyForPrograms(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1';
}
