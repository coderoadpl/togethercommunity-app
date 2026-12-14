import { EventEmitter } from 'node:events';
import { IncomingMessage, type RequestOptions } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createDomainRoutingProbe } from './dns-routing-http.js';
import type * as addressPolicy from './dns-public-address.js';

vi.mock('./dns-public-address.js', async (importOriginal) => {
  const actual = await importOriginal<typeof addressPolicy>();
  return { ...actual, publicDomainIpv4: (address: string) => address === '192.0.2.1' || actual.publicDomainIpv4(address) };
});

const address = '192.0.2.1';
const host = 'shop.example.net';
const nonce = 'ab'.repeat(16);
const body = 'a0'.repeat(32);

const harness = (options: {
  status?: number;
  headers?: IncomingMessage['headers'];
  chunks?: string[];
  end?: boolean;
  waitForResponse?: boolean;
} = {}) => {
  const response = new IncomingMessage(new Socket());
  response.statusCode = options.status ?? 200;
  response.headers = options.headers ?? {};
  const events = new EventEmitter();
  const destroy = vi.fn();
  const send = vi.fn((_options: RequestOptions, receive: (incoming: IncomingMessage) => void) => ({
    on: events.on.bind(events), destroy,
    end: () => {
      if (options.waitForResponse === true) return;
      receive(response);
      for (const chunk of options.chunks ?? [body.slice(0, 11), body.slice(11)]) response.emit('data', Buffer.from(chunk));
      if (options.end !== false) response.emit('end');
    },
  }));
  return { send, destroy, response, probe: createDomainRoutingProbe(send) };
};

describe('pinned routing HTTP probe', () => {
  it('uses the pinned numeric peer with only the exact Host and challenge path', async () => {
    const { send, probe } = harness({ headers: { 'content-encoding': 'identity' } });
    expect(await probe(address, host, nonce)).toEqual(Buffer.from(body));
    expect(send.mock.calls.map(([options]) => options)).toEqual([{
      hostname: address, family: 4, port: 80, method: 'GET', agent: false,
      path: `/.well-known/together-domain-check?nonce=${nonce}`, headers: { Host: host }, maxHeaderSize: 8192,
    }]);
  });

  it.each([
    { status: 301, headers: { location: `http://${host}/` } },
    { status: 302, headers: { location: 'https://other.example.net/' } },
    { status: 204 }, { headers: { 'content-encoding': 'gzip' } },
    { headers: { 'content-length': '65' } }, { chunks: [body, 'a'], end: false }, { chunks: ['short'] },
  ])('does not follow redirects and fails closed on unsuitable responses: %j', async (response) => {
    const { send, destroy, probe } = harness(response);
    expect(await probe(address, host, nonce)).toBeNull();
    expect(send).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('does not dial a hostname, private address, invalid path host, or malformed nonce', async () => {
    const { send, probe } = harness();
    for (const [peer, hostname, challenge] of [
      ['edge.example.org', host, nonce], ['192.0.2.2', host, nonce],
      [address, `${host}/path`, nonce], [address, host, `${nonce}&other=1`],
    ] as const) expect(await probe(peer, hostname, challenge)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('destroys a pending request and ignores its partial body when the caller aborts', async () => {
    const { destroy, response, probe } = harness({ chunks: ['a'], end: false });
    const controller = new AbortController();
    const pending = probe(address, host, nonce, controller.signal);
    controller.abort();
    expect(await pending).toBeNull();
    expect(destroy).toHaveBeenCalledOnce();
    expect(response.destroyed).toBe(true);
  });

  it('uses the complete-exchange deadline even when no response headers arrive', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
    const { destroy, probe } = harness({ waitForResponse: true });
    const pending = probe(address, host, nonce);
    expect(timeout).toHaveBeenCalledWith(3_000);
    timeout.mockRestore();
    controller.abort();
    expect(await pending).toBeNull();
    expect(destroy).toHaveBeenCalledOnce();
  });
});
