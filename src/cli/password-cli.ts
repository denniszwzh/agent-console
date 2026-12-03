import os from 'node:os';
import { bumpEpoch, MIN_PASSWORD_LENGTH, readAuthFile, setPassword } from '../server/remote/password.js';
import { defaultPrompter, type Prompter } from './prompt.js';

/** Sets the remote username and password. Returns false (nothing written) on invalid input. */
export async function runSetPassword(p: Prompter = defaultPrompter, log: (s: string) => void = console.log): Promise<boolean> {
  const existing = readAuthFile();
  const username = (await p.ask('Username', existing?.username ?? os.userInfo().username)).trim();
  if (!username) {
    log('Username must not be empty.');
    return false;
  }
  const password = await p.askHidden('New password');
  if ([...password.normalize('NFKC')].length < MIN_PASSWORD_LENGTH) {
    log(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    return false;
  }
  if ((await p.askHidden('Confirm password')) !== password) {
    log('Passwords do not match.');
    return false;
  }
  try {
    await setPassword(username, password);
  } catch (e) {
    log(e instanceof Error ? e.message : String(e));
    return false;
  }
  log(`Password saved for ${username}.`);
  if (existing) log('Existing remote sign-ins were signed out.');
  return true;
}

/** Invalidates every remote session. The running server notices the auth file change itself. */
export async function runLogoutAll(log: (s: string) => void = console.log): Promise<boolean> {
  if (!bumpEpoch()) {
    log('No remote password is set. Run "agent-console set-password" first.');
    return false;
  }
  log('Signed out all remote sessions.');
  return true;
}
