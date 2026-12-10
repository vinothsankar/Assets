import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, setCsrfToken, toFieldErrors } from './client';

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

function stubFetch(status: number, body?: unknown) {
  const fn = vi.fn().mockImplementation(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('api client', () => {
  it('sends credentials and the CSRF header on unsafe methods only', async () => {
    const fn = stubFetch(200, { ok: true });
    setCsrfToken('tok');
    await api('/employees', { method: 'POST', body: { a: 1 } });
    await api('/employees');
    const [, post] = fn.mock.calls[0];
    const [, get] = fn.mock.calls[1];
    expect(post.credentials).toBe('include');
    expect(post.headers['X-CSRF-Token']).toBe('tok');
    expect(get.headers['X-CSRF-Token']).toBeUndefined();
  });

  it('throws ApiError and maps codes and details to field errors', async () => {
    stubFetch(409, { error: { code: 'DUPLICATE_SERIAL', message: 'Serial exists', requestId: 'r1' } });
    const err = await api('/assets', { method: 'POST', body: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(toFieldErrors(err)).toEqual({ serialNumber: 'Serial exists' });

    const withDetails = new ApiError(422, 'VALIDATION_ERROR', 'Invalid', { fields: [{ field: 'name', message: 'Required' }] });
    expect(toFieldErrors(withDetails)).toEqual({ name: 'Required' });
  });
});
