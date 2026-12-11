import { describe, expect, it } from 'vitest';
import { codaryImageFile, codaryImageProxyPath } from '../../admin/lib/codary-panel.js';

const fake = (body: Blob | null, ok = true) => (async () => ({ ok, blob: async () => body ?? new Blob([]) })) as unknown as typeof fetch;

describe('TKT-0490 follow-up — "Insert into reply" also brings the Codary image', () => {
  it('turns the Codary image into a File the reply box can stage', async () => {
    const f = await codaryImageFile('https://codary.example/team5/guide_12w6il.jpg', fake(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' })));
    expect(f).not.toBeNull();
    expect(f!.type).toBe('image/jpeg');
    expect(f!.name).toBe('guide_12w6il.jpg');
    expect(f!.size).toBe(3);
  });
  it('goes through our server, never a direct cross-origin fetch', async () => {
    let asked = '';
    await codaryImageFile('https://codary.example/team5/a b.jpg', (async (u: string) => { asked = u; return { ok: true, blob: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }) }; }) as unknown as typeof fetch);
    expect(asked).toBe(codaryImageProxyPath('https://codary.example/team5/a b.jpg'));
    expect(asked.startsWith('/admin/api/codary/image?url=https%3A%2F%2Fcodary.example')).toBe(true);
  });
  it('guesses the type from the extension when the server sends none', async () => {
    const f = await codaryImageFile('https://codary.example/a/b.png', fake(new Blob([new Uint8Array([1])])));
    expect(f!.type).toBe('image/png');
  });
  it('returns null on an HTTP error, a non-image, or a network failure (the box then shows how to copy it)', async () => {
    expect(await codaryImageFile('https://codary.example/x.jpg', fake(null, false))).toBeNull();
    expect(await codaryImageFile('https://codary.example/x.html', fake(new Blob(['<html>'], { type: 'text/html' })))).toBeNull();
    expect(await codaryImageFile('https://codary.example/x.jpg', (async () => { throw new Error('cors'); }) as unknown as typeof fetch)).toBeNull();
  });
});
