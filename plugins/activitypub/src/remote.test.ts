import { describe, expect, it } from 'vite-plus/test';
import { blockedRequest, claimedActor, MAX_PEEK_BYTES, peekBody } from './remote.ts';
import type { ApData } from './types.ts';

const INBOX = 'https://blog.example/inbox';
const CHUNK = 64 * 1024;

/** An endless body that counts how much of it was pulled. */
function endlessBody(): { stream: ReadableStream<Uint8Array>; pulled: () => number } {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulled += CHUNK;
        controller.enqueue(new Uint8Array(CHUNK).fill(0x20));
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, pulled: () => pulled };
}

function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request(INBOX, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/activity+json', ...headers },
    duplex: 'half',
  } as RequestInit);
}

const activity = (actor: string) => JSON.stringify({ type: 'Create', actor });

describe('peeking at an inbox body', () => {
  it('stops reading a POST without a Content-Length at the limit', async () => {
    const { stream, pulled } = endlessBody();
    expect(await peekBody(post(stream))).toBeNull();
    expect(pulled()).toBeGreaterThan(0);
    expect(pulled()).toBeLessThanOrEqual(MAX_PEEK_BYTES + 2 * CHUNK);
  });

  it('reads a small body sent without a Content-Length', async () => {
    const actor = 'https://remote.example/users/carol';
    const chunked = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(activity(actor)));
        controller.close();
      },
    });
    expect(await claimedActor(post(chunked))).toBe(actor);
  });

  it('stops reading a body longer than its Content-Length claims', async () => {
    const { stream, pulled } = endlessBody();
    const request = post(stream, { 'content-length': '100' });
    expect(await peekBody(request)).toBeNull();
    expect(pulled()).toBeLessThanOrEqual(MAX_PEEK_BYTES + 2 * CHUNK);
    // The request itself stays readable for Fedify.
    const reader = request.body!.getReader();
    expect((await reader.read()).value?.byteLength).toBe(CHUNK);
    await reader.cancel();
  });

  it('skips a body whose declared length is over the limit or not a number', async () => {
    for (const length of [String(MAX_PEEK_BYTES + 1), '-1', '1e3', 'abc', '']) {
      const { stream, pulled } = endlessBody();
      expect(await peekBody(post(stream, { 'content-length': length })), length).toBeNull();
      expect(pulled(), length).toBe(0);
    }
  });

  it('reads a body of exactly the limit and leaves it whole for Fedify', async () => {
    const actor = 'https://remote.example/users/carol';
    const head = activity(actor);
    const text = head + ' '.repeat(MAX_PEEK_BYTES - head.length);
    const request = post(text, { 'content-length': String(MAX_PEEK_BYTES) });
    expect(await peekBody(request)).toBe(text);
    expect(await claimedActor(request)).toBe(actor);
    expect(await request.text()).toBe(text);
  });

  it('counts bytes, not characters', async () => {
    const limit = 8;
    const text = 'あいう'; // 9 bytes
    expect(await peekBody(post(text, { 'content-length': '9' }), limit)).toBeNull();
    expect(await peekBody(post(text, { 'content-length': '9' }), 9)).toBe(text);
  });
});

describe('early refusal of blocked servers', () => {
  const data = {
    plugin: {
      settings: async () => ({ blockedHosts: ['bad.example'] }),
      services: { context: { repo: { listDomainBlocks: async () => [] } } },
    },
  } as unknown as ApData;
  const signedBy = (host: string) => ({
    signature: `keyId="https://${host}/users/x#main-key",algorithm="rsa-sha256",headers="(request-target)",signature="AA=="`,
  });

  it('refuses a blocked signer however large or unmeasured the body is', async () => {
    const chunked = endlessBody();
    expect(await blockedRequest(data, post(chunked.stream, signedBy('bad.example')))).toBe(true);
    expect(chunked.pulled()).toBeLessThanOrEqual(MAX_PEEK_BYTES + 2 * CHUNK);

    const lying = endlessBody();
    const headers = { ...signedBy('bad.example'), 'content-length': '10' };
    expect(await blockedRequest(data, post(lying.stream, headers))).toBe(true);
    expect(lying.pulled()).toBeLessThanOrEqual(MAX_PEEK_BYTES + 2 * CHUNK);

    const big = activity('https://good.example/u') + ' '.repeat(MAX_PEEK_BYTES);
    const declared = { ...signedBy('bad.example'), 'content-length': String(big.length) };
    expect(await blockedRequest(data, post(big, declared))).toBe(true);
  });

  it('refuses a blocked actor in a body it can peek at', async () => {
    const body = activity('https://bad.example/users/x');
    const headers = { ...signedBy('good.example'), 'content-length': String(body.length) };
    expect(await blockedRequest(data, post(body, headers))).toBe(true);
  });

  it('lets an unpeekable body from an unblocked signer through to Fedify', async () => {
    // Fedify then requires the actor to own the signing key, and every inbox listener checks
    // the actor against the blocks again.
    const { stream } = endlessBody();
    expect(await blockedRequest(data, post(stream, signedBy('good.example')))).toBe(false);
  });
});
