import readline from 'node:readline';
import { StringDecoder } from 'node:string_decoder';

/** Reads one line from stdin; only y / yes (any case) confirms. */
export async function askYesNo(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => {
    rl.once('close', () => resolve(''));
    rl.question(question, resolve);
  });
  rl.close();
  return ['y', 'yes'].includes(answer.trim().toLowerCase());
}

export interface CliConfirm {
  confirm: (q: string) => Promise<boolean>;
  /** Questions that were answered "no" only because there is no terminal. */
  skipped: string[];
}

/**
 * The confirmation used by install and uninstall: --yes answers yes; a terminal asks; otherwise the answer
 * is no and stdin is never read, so a script or an agent cannot hang or silently stop halfway.
 */
export function makeCliConfirm(
  opts: { yes: boolean; interactive: boolean },
  ask: (q: string) => Promise<boolean> = askYesNo,
  log: (s: string) => void = console.log,
): CliConfirm {
  const skipped: string[] = [];
  const confirm = async (q: string): Promise<boolean> => {
    if (opts.yes) return true;
    if (opts.interactive) return ask(q);
    log(`${q}no (no terminal: run it in a terminal, or add --yes)`);
    skipped.push(q.trim());
    return false;
  };
  return { confirm, skipped };
}

export interface Prompter {
  ask(q: string, def?: string): Promise<string>;
  askHidden(q: string): Promise<string>;
}

let pipedRl: readline.Interface | undefined;
let stdinLines: AsyncIterator<string> | undefined;

/** Non-TTY stdin (pipes): one shared line reader, so consecutive prompts do not lose buffered lines. */
async function readPipedLine(q: string): Promise<string> {
  if (!stdinLines) {
    process.stderr.write('(input is not a terminal; it will be visible)\n');
    pipedRl = readline.createInterface({ input: process.stdin });
    stdinLines = pipedRl[Symbol.asyncIterator]();
  }
  process.stdout.write(q);
  const next = await stdinLines.next();
  return next.done ? '' : next.value;
}

/** Releases piped stdin so the process can exit even when the writer keeps the pipe open. */
export function closePipedInput(): void {
  pipedRl?.close();
  pipedRl = undefined;
  stdinLines = undefined;
  process.stdin.pause();
}

export type TtyInput = Pick<NodeJS.ReadStream, 'on' | 'off' | 'pause' | 'resume' | 'setRawMode'>;

/**
 * Reads a line from a TTY without echoing it. Raw mode is restored on every exit path, including
 * Ctrl+C. Escape sequences (arrows, Home, End) are ignored; multi-byte input is decoded across chunks.
 */
export function readHiddenTty(q: string, stdin: TtyInput = process.stdin as TtyInput, out: { write(s: string): unknown } = process.stdout): Promise<string> {
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let buf = '';
    // null = plain text; 'esc' = just after ESC; 'csi' = inside ESC [ ...; 'ss3' = after ESC O.
    let esc: null | 'esc' | 'csi' | 'ss3' = null;
    const finish = (err?: Error) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      out.write('\n');
      if (err) reject(err);
      else resolve(buf);
    };
    const onData = (chunk: Buffer | string) => {
      for (const ch of typeof chunk === 'string' ? chunk : decoder.write(chunk)) {
        // Enter and Ctrl+C always win, even in the middle of an escape sequence.
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Error('Cancelled.'));
        if (esc === 'esc') {
          if (ch === '[') esc = 'csi';
          else if (ch === 'O') esc = 'ss3';
          else esc = null; // not a sequence: treat this character as normal input
          if (esc !== null) continue;
        } else if (esc === 'ss3') {
          esc = null;
          continue;
        } else if (esc === 'csi') {
          if (ch >= '@' && ch <= '~') esc = null;
          continue;
        }
        if (ch === '\u001b') esc = 'esc';
        else if (ch === '\u007f' || ch === '\b') buf = [...buf].slice(0, -1).join('');
        else if (ch >= ' ') buf += ch;
      }
    };
    out.write(q);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

/** Asks on a TTY. Ctrl+C or EOF rejects with "Cancelled." instead of taking the default. */
export function askTty(prompt: string, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<string> {
  const rl = readline.createInterface({ input, output });
  return new Promise<string>((resolve, reject) => {
    let answered = false;
    rl.once('SIGINT', () => rl.close());
    rl.once('close', () => {
      if (answered) return;
      process.stdout.write('\n');
      reject(new Error('Cancelled.'));
    });
    rl.question(prompt, (a) => {
      answered = true;
      rl.close();
      resolve(a);
    });
  });
}

export const defaultPrompter: Prompter = {
  async ask(q, def) {
    const prompt = def ? `${q} [${def}]: ` : `${q}: `;
    const answer = process.stdin.isTTY ? await askTty(prompt) : await readPipedLine(prompt);
    return answer.trim() || def || '';
  },
  askHidden: (q) => (process.stdin.isTTY ? readHiddenTty(`${q}: `) : readPipedLine(`${q}: `)),
};

/** True when both stdin and stdout are terminals, so prompting is possible. */
export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}
