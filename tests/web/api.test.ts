import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../src/web/api.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const respond = (status: number, body: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status, statusText: 'Conflict', headers: { 'Content-Type': 'application/json' } })),
  );

describe('api errors', () => {
  it('keep the parsed error body', async () => {
    respond(409, JSON.stringify({ error: 'file is already part of this review', fileId: 'f1' }));
    const e = await api.addFile('u1', 'C:/work/a.ts').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).message).toBe('file is already part of this review');
    expect((e as ApiError).status).toBe(409);
    expect((e as ApiError).data).toEqual({ error: 'file is already part of this review', fileId: 'f1' });
  });

  it('keep the status text when the body is not a JSON object', async () => {
    respond(409, 'not json');
    const e = (await api.addFile('u1', 'a.ts').catch((x: unknown) => x)) as ApiError;
    expect(e.message).toBe('409 Conflict');
    expect(e.data).toBeUndefined();
  });
});
