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

describe('api.filePreview', () => {
  it('asks for another window of the file with from or until', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await api.filePreview('u1', 'reply-1', 'a.log:7533');
    await api.filePreview('u1', 'reply-1', 'a.log:7533', { from: 4097 });
    await api.filePreview('u1', 'reply-1', 'a.log:7533', { until: 4096 });
    const urls = fetchMock.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(urls).toEqual([
      '/api/units/u1/file?source=reply-1&href=a.log%3A7533',
      '/api/units/u1/file?source=reply-1&href=a.log%3A7533&from=4097',
      '/api/units/u1/file?source=reply-1&href=a.log%3A7533&until=4096',
    ]);
  });
});
