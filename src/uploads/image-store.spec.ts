import { afterEach, describe, expect, it, vi } from 'vitest';
import { R2ImageStore } from './image-store.js';

describe('R2ImageStore', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const store = () =>
    new R2ImageStore({
      accountId: 'a'.repeat(32),
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      bucket: 'images',
      publicUrl: 'https://img.example.com',
    });

  it('puts the file in the bucket, signed, and reads it from the public address', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const images = store();

    await images.put('abc.webp', Buffer.from('img'), 'image/webp');

    const [request] = fetch.mock.calls[0] as unknown as [Request];
    expect(request.method).toBe('PUT');
    expect(request.url).toBe(
      `https://${'a'.repeat(32)}.r2.cloudflarestorage.com/images/abc.webp`,
    );
    expect(request.headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=key\/\d{8}\/auto\/s3\/aws4_request/,
    );
    expect(request.headers.get('content-type')).toBe('image/webp');
    expect(request.headers.get('cache-control')).toContain('immutable');
    expect(images.baseUrl).toBe('https://img.example.com/');
  });

  it('fails without saying where, when R2 refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('AccessDenied', { status: 403 })),
    );
    await expect(
      store().put('abc.webp', Buffer.from('img'), 'image/webp'),
    ).rejects.toThrow(/^R2 answered 403$/);
  });
});
