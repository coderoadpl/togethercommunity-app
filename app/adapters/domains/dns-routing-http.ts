import { request, type IncomingMessage, type RequestOptions } from 'node:http';
import { DOMAIN_ROUTING_CHECK_PATH, domainRoutingNonce } from '#core/domain/domain-routing-challenge.js';
import { canonicalPublicDnsHost } from '#core/domain/custom-domain.js';
import { publicDomainIpv4 } from './dns-public-address.js';

const ROUTING_HTTP_BUDGET_MS = 3_000;
const SIGNATURE_BYTES = 64;

export type DomainRoutingProbe = (address: string, host: string, nonce: string, caller?: AbortSignal) => Promise<Buffer | null>;
interface ProbeRequest {
  end(): void;
  destroy(): void;
  on(event: 'error' | 'close', listener: () => void): unknown;
}
type HttpRequest = (options: RequestOptions, listener: (response: IncomingMessage) => void) => ProbeRequest;

const validHeaders = (response: IncomingMessage): boolean => {
  if (response.statusCode !== 200 ||
    (response.headers['content-encoding'] !== undefined && response.headers['content-encoding'] !== 'identity')) return false;
  const length = response.headers['content-length'];
  return length === undefined || (/^\d+$/.test(length) && Number(length) <= SIGNATURE_BYTES);
};

export const createDomainRoutingProbe = (send: HttpRequest = request): DomainRoutingProbe =>
  async (address, host, nonce, caller) => {
    if (!publicDomainIpv4(address) || canonicalPublicDnsHost(host) !== host || domainRoutingNonce(`nonce=${nonce}`) === null) return null;
    const timer = AbortSignal.timeout(ROUTING_HTTP_BUDGET_MS);
    const signal = caller === undefined ? timer : AbortSignal.any([timer, caller]);
    if (signal.aborted) return null;
    try {
      return await new Promise<Buffer | null>((resolve) => {
        let destroyRequest: () => void = () => undefined;
        let response: IncomingMessage | undefined;
        let settled = false;
        const finish = (result: Buffer | null) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', fail);
          if (result === null) {
            response?.destroy();
            destroyRequest();
          }
          resolve(result);
        };
        const fail = () => finish(null);
        const pending = send({
          hostname: address,
          family: 4,
          port: 80,
          method: 'GET',
          path: `${DOMAIN_ROUTING_CHECK_PATH}?nonce=${nonce}`,
          agent: false,
          headers: { Host: host },
          maxHeaderSize: 8_192,
        }, (incoming) => {
          response = incoming;
          response.on('error', fail);
          response.once('close', fail);
          if (settled || !validHeaders(response)) {
            if (settled) response.destroy();
            else fail();
            return;
          }
          const bytes = Buffer.alloc(SIGNATURE_BYTES);
          let offset = 0;
          response.on('data', (chunk: Buffer) => {
            if (chunk.length + offset > SIGNATURE_BYTES) return fail();
            offset += chunk.copy(bytes, offset);
          });
          response.once('end', () => finish(offset === SIGNATURE_BYTES && !signal.aborted ? bytes : null));
        });
        destroyRequest = () => { pending.destroy(); };
        pending.on('error', fail);
        pending.on('close', fail);
        if (settled) pending.destroy();
        else if (signal.aborted) fail();
        else {
          signal.addEventListener('abort', fail, { once: true });
          pending.end();
        }
      });
    } catch {
      return null;
    }
  };
