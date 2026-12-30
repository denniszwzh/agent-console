import type { UiSettings } from './ui-settings.js';

export type AgentKind = 'claude' | 'codex';

export interface Block {
  id: string;
  kind: string;
  text: string;
  startLine: number;
  endLine: number;
  headingPath: string[];
  /** Number of an ordered list item within its list (items are split into separate blocks). */
  ordinal?: number;
}

export interface Source {
  id: string;
  kind: 'reply' | 'file';
  path?: string;
  content: string;
  blocks: Block[];
  language?: string;
  binary?: boolean;
  image?: boolean;
  truncated?: boolean;
  error?: string;
  /**
   * Set when the file is not in the agent's own edit records but was found by the end-of-turn scan
   * ('git': changed in `git status` since the turn started; 'mtime': modified since the turn started
   * in a folder without git, so it may not be the agent's change).
   */
  detectedBy?: 'git' | 'mtime';
  /**
   * Set on files of a turn recreated from a transcript whose contents were not kept (only the newest
   * recreated turn of a session snapshots its files); `content` is empty. Not an error.
   */
  notCaptured?: true;
}

// sourceId is 'msg:<messageId>' for anchors on an answer.
export interface Anchor {
  sourceId: string;
  blockId: string;
  quote: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  blocks?: Block[];
}

export type ThreadStatus = 'draft' | 'answering' | 'awaiting' | 'error' | 'stopped' | 'expired';

export interface Thread {
  id: string;
  unitId: string;
  parentThreadId: string | null;
  anchor: Anchor;
  forkFromSessionId: string;
  sessionId: string | null;
  status: ThreadStatus;
  messages: Message[];
  error?: string;
}

/** A prompt the user sent in the main session (read from the agent's transcript). */
export interface TurnPrompt {
  text: string;
  at: string;
}

export type UnitStatus = 'open' | 'stale';

export interface ReviewUnit {
  id: string;
  agent: AgentKind;
  sessionId: string;
  cwd: string;
  createdAt: string;
  reply: Source;
  files: Source[];
  threads: Thread[];
  status: UnitStatus;
  warnings: { at: string; threadId: string; paths: string[] }[];
  /** Set when the end-of-turn scan left files out (over the per-turn cap) or did not finish its walk. */
  scanNotice?: { omitted: number; incomplete: boolean };
  /** The agent's transcript (Claude) or rollout (Codex) as reported by the Stop hook; used to read the session name. */
  transcriptPath?: string;
  /**
   * The prompts that led to this reply, oldest first (at most the newest few; see promptsOmitted).
   * Undefined until read from the transcript; [] when read and none was found.
   */
  prompts?: TurnPrompt[];
  /** Earlier prompts of the same turn left out of `prompts`. */
  promptsOmitted?: number;
  /** 'recovered': recreated at startup from a transcript, for a turn that ended while the server was down. */
  origin?: 'recovered';
}

export interface Config {
  port: number;
  concurrency: number;
  hardGate: boolean;
  /** Upper bound for one fork run, in milliseconds. */
  runTimeoutMs: number;
  /** Optional password-protected HTTPS entry; validated by resolveRemoteConfig. */
  remote?: unknown;
  /** File preview guard mode; validated by resolveFilePreviewMode. */
  filePreview?: unknown;
  /** Which main sessions get the drawing rules; validated by resolveDrawingHints. */
  drawingHints?: unknown;
}

/** One row of the session list (GET /api/sessions). */
export interface SessionSummary {
  sessionId: string;
  agent: AgentKind;
  cwd: string;
  lastActivity: string;
  /** The agent's own session name, or the first prompt when it has none (see titleSource). */
  title?: string;
  titleSource?: 'agent' | 'prompt';
  /** When the session started (first transcript record). */
  createdAt?: string;
  /** Last time the session's transcript changed. */
  lastModified?: string;
  /** The project of the folder the session started in (the main repository for a git worktree). */
  project?: { key: string; root: string; worktree?: string };
}

/** A main session that is working on a turn right now (GET /api/activity). */
export interface SessionActivity {
  sessionId: string;
  agent: AgentKind;
  /** Working directory reported by the prompt hook ('' if unknown). */
  cwd: string;
  /** When the user sent the prompt (ISO time). */
  since: string;
  /** Last time the session's transcript grew (ISO time); equals `since` until it does. */
  lastChange: string;
  /** First line of the prompt, shortened. */
  prompt?: string;
}

/** Whether the Node.js the server runs on was moved or removed (GET /api/node-status). */
export interface NodeStatus {
  moved: boolean;
  /** Start at login is set up, so its entry has to be written again; false while not moved. */
  startsAtLogin: boolean;
}

/** Notification pushed over SSE (GET /api/events); clients refetch on receipt. */
export type ServerEvent =
  /** `recovered` is set for units recreated at startup from a transcript (no notification, no auto-select). */
  | { type: 'unit.created'; unitId: string; sessionId: string; recovered?: true }
  | { type: 'unit.updated'; unitId: string; sessionId: string }
  | { type: 'activity.updated'; sessionId: string }
  /** Sent on the external entry only, to the streams of a session that was just signed out; the stream then ends. */
  | { type: 'auth.revoked' }
  /** Sidebar settings changed; carries the full new settings. */
  | { type: 'ui-settings.updated'; settings: UiSettings }
  /** The server's Node.js was moved, or is back; carries the full new status. */
  | { type: 'node-status.updated'; status: NodeStatus };

/** A file opened from a link in a reply, for the preview tab. */
export interface FilePreview {
  /** The path as the link wrote it (after decoding). */
  path: string;
  /** Real path on disk (what "Add to review" sends). */
  absolutePath: string;
  /** pathKey(absolutePath) on the server: case-insensitive on a Windows server; the client dedupes tabs on it. */
  key: string;
  language?: string;
  /** The window of the file that was read: at most 1 MiB and 20,000 lines. */
  content: string;
  /** Number of the window's first line in the file (1-based). */
  startLine: number;
  /** Lines in `content`. */
  lineCount: number;
  /** The file goes on after the window. */
  truncated?: boolean;
  binary?: boolean;
  /** Lines in the whole file, when the read reached its end. */
  totalLines?: number;
  /** The requested line is not in the window: past the end of the file, or too far in to search. */
  missedLine?: { line: number; reason: 'past-end' | 'too-far' };
}

/** Another window of a previewed file: from a line on, or up to a line. */
export type PreviewPage = { from: number } | { until: number };
