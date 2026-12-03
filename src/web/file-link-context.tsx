import { createContext } from 'react';
import type { FileHref } from '../shared/file-links.js';

/** A file link clicked in rendered Markdown, with the source it came from. */
export interface FileLinkTarget {
  unitId: string;
  sourceId: string;
  /** The link's raw Markdown url, exactly as the server finds it in the source. */
  href: string;
  ref: FileHref;
}

/** Opens a file link in the panel; null where file links cannot be opened. */
export const OpenFileLinkContext = createContext<((t: FileLinkTarget) => void) | null>(null);
