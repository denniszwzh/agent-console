// File names whose extension says nothing (or something misleading) about their syntax.
const BY_NAME: Record<string, string> = {
  'cmakelists.txt': 'cmake',
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
};

/**
 * The language tag stored with a file: a well-known file name's language, else the lower-cased extension.
 * Accepts `/` and `\` separators so it works the same on every platform.
 */
export function fileLanguage(filePath: string): string | undefined {
  const name = (filePath.split(/[\\/]/).pop() ?? '').toLowerCase();
  const known = BY_NAME[name] ?? (name.startsWith('dockerfile.') ? 'dockerfile' : undefined);
  if (known) return known;
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : undefined;
}
