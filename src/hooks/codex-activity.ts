import path from 'node:path';
import { drawingHookOutput } from '../shared/drawing.js';
import { callServer, readStdin, wantsDrawingHints } from './client.js';

/** Characters of the prompt sent to the panel (it only shows the first line, shortened). */
const PROMPT_CHARS = 200;

function writeStdout(s: string): Promise<void> {
  return new Promise((resolve, reject) => process.stdout.write(s, (e) => (e ? reject(e) : resolve())));
}

/**
 * Tells the panel that a Codex turn started (UserPromptSubmit) or was interrupted (Interrupt).
 * Stdout of a UserPromptSubmit hook is added to the model's context, so the only thing ever printed
 * is the drawing rules, as JSON, for a prompt that asks for a picture (unless config.json `drawingHints` is
 * 'off'); it is written before the server call so the hook's time budget cannot cut it off. Interrupt prints nothing (plain text is
 * invalid there). Never throws.
 */
export async function forwardCodexActivity(
  raw: string,
  post: typeof callServer = callServer,
  write: (s: string) => Promise<void> = writeStdout,
  drawingHints: () => boolean = () => wantsDrawingHints('codex'),
): Promise<void> {
  try {
    const input = JSON.parse(raw) as {
      hook_event_name?: unknown;
      session_id?: unknown;
      cwd?: unknown;
      transcript_path?: unknown;
      prompt?: unknown;
      turn_id?: unknown;
    } | null;
    const sessionId = input?.session_id;
    if (typeof sessionId !== 'string' || !sessionId) return;
    if (input?.hook_event_name === 'UserPromptSubmit') {
      const rules = drawingHookOutput(input.prompt);
      const context = rules && drawingHints() ? rules : ''; // config.json is read only for a drawing prompt
      if (context) await write(context);
      await post('POST', '/api/hooks/codex/prompt', {
        session_id: sessionId,
        cwd: typeof input.cwd === 'string' ? input.cwd : undefined,
        transcript_path: typeof input.transcript_path === 'string' ? input.transcript_path : undefined,
        prompt: typeof input.prompt === 'string' ? input.prompt.slice(0, PROMPT_CHARS) : undefined,
        turn_id: typeof input.turn_id === 'string' ? input.turn_id : undefined,
      });
    } else if (input?.hook_event_name === 'Interrupt') {
      await post('POST', '/api/hooks/codex/interrupt', {
        session_id: sessionId,
        turn_id: typeof input.turn_id === 'string' ? input.turn_id : undefined,
      });
    }
  } catch {
    // Never disturb the Codex session.
  }
}

async function main(): Promise<void> {
  if (process.env.AGENT_CONSOLE_FORK === '1') return;
  await forwardCodexActivity(await readStdin());
}

// Run only when executed as the hook script, not when imported (tests).
if (/^codex-activity\.(js|ts)$/.test(path.basename(process.argv[1] ?? ''))) {
  // Hard budget well below Codex's 3 s cap for Interrupt hooks (node startup comes on top);
  // exit 0 either way.
  setTimeout(() => process.exit(0), 2000).unref();
  main().finally(() => process.exit(0));
}
