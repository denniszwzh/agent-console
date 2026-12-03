/** A local file reference parsed out of a Markdown link target. */
export interface FileHref {
  path: string;
  line?: number;
  endLine?: number;
}

/** `name:12`, `name:12-20`, `name:12:7`, optionally followed by a `#fragment`. */
const NAME_LINE_RE = /^[^\\/:#?]+:\d+(?:-\d+)?(?::\d+)?(?:#.*)?$/;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const DRIVE_PATH_RE = /^[a-zA-Z]:[\\/]/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DOMAIN_SUFFIX_RE = /\.(?:com|net|org|io|dev|app|local)$/i;

/** `host:port` lookalikes: localhost, IPv4 addresses and common domain suffixes. */
function looksLikeHost(name: string): boolean {
  return name.toLowerCase() === 'localhost' || IPV4_RE.test(name) || DOMAIN_SUFFIX_RE.test(name);
}

function toLine(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/**
 * Parses a Markdown link target that may refer to a local file, optionally with
 * a line or line range (`a.ts:42`, `a.ts:42-50`, `a.ts#L42-L50`). Returns null
 * for anything that is not a local file reference: web URLs, other schemes,
 * in-page anchors, UNC paths and `host:port` lookalikes. Never throws.
 */
export function parseFileHref(href: string): FileHref | null {
  let s = href.trim();
  if (!s) return null;

  if (/^file:\/\//i.test(s)) {
    const rest = s.slice('file://'.length);
    const slash = rest.indexOf('/');
    const host = slash === -1 ? rest : rest.slice(0, slash);
    if (host !== '' && host.toLowerCase() !== 'localhost') return null;
    if (slash === -1) return null;
    s = rest.slice(slash);
  }

  if (/^[\\/]{2}/.test(s) || s.startsWith('#')) return null;

  const nameLine = NAME_LINE_RE.test(s);
  if (SCHEME_RE.test(s) && !DRIVE_PATH_RE.test(s) && !nameLine) return null;

  if (/^\/[a-zA-Z]:[\\/]/.test(s)) s = s.slice(1);

  let fragment = '';
  const hash = s.indexOf('#');
  if (hash !== -1) {
    fragment = s.slice(hash + 1);
    s = s.slice(0, hash);
  }

  let line: number | undefined;
  let endLine: number | undefined;
  const frag = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
  if (frag) {
    line = toLine(frag[1]);
    endLine = toLine(frag[2]);
  }

  const tail = /:(\d+)(?:-(\d+))?(?::\d+)?$/.exec(s);
  if (tail && tail.index > 0) {
    if (nameLine && looksLikeHost(s.slice(0, tail.index))) return null;
    s = s.slice(0, tail.index);
    line = toLine(tail[1]);
    endLine = toLine(tail[2]);
  }

  let path: string;
  try {
    path = decodeURIComponent(s);
  } catch {
    return null;
  }
  if (!path) return null;

  const result: FileHref = { path };
  if (line !== undefined) {
    result.line = line;
    if (endLine !== undefined && endLine !== line) {
      result.line = Math.min(line, endLine);
      result.endLine = Math.max(line, endLine);
    }
  }
  return result;
}
