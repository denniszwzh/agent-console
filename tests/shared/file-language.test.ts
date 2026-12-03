import { describe, it, expect } from 'vitest';
import { fileLanguage } from '../../src/shared/file-language.js';

describe('fileLanguage', () => {
  it('uses the lower-cased extension', () => {
    expect(fileLanguage('src/main.CPP')).toBe('cpp');
    expect(fileLanguage('C:\\repo\\tools\\build.ps1')).toBe('ps1');
    expect(fileLanguage('notes.txt')).toBe('txt');
  });

  it('recognises well-known file names without a telling extension', () => {
    expect(fileLanguage('CMakeLists.txt')).toBe('cmake');
    expect(fileLanguage('sub/dir/cmakelists.txt')).toBe('cmake');
    expect(fileLanguage('C:\\repo\\Dockerfile')).toBe('dockerfile');
    expect(fileLanguage('docker/Dockerfile.dev')).toBe('dockerfile');
    expect(fileLanguage('Containerfile')).toBe('dockerfile');
    expect(fileLanguage('Makefile')).toBe('makefile');
    expect(fileLanguage('GNUmakefile')).toBe('makefile');
  });

  it('returns undefined when there is nothing to go on', () => {
    expect(fileLanguage('LICENSE')).toBeUndefined();
    expect(fileLanguage('.gitignore')).toBeUndefined();
  });
});
