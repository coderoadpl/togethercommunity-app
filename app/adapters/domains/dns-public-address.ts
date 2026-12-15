import { isIP } from 'node:net';
import { privateNetworkAddress, privateNetworkHostname } from '#core/domain/network.js';

export const publicDomainIpv4 = (address: string): boolean =>
  isIP(address) === 4 && !privateNetworkAddress(address) &&
  !/^(?:192\.(?:0\.(?:0|2)|88\.99)|198\.51\.100|203\.0\.113)\./.test(address);

export const publicDomainIpv6 = (address: string): boolean => {
  if (address.includes('%') || isIP(address) !== 6 || privateNetworkAddress(address)) return false;
  const [first, second] = address.split(':');
  const a = Number.parseInt(first ?? '', 16);
  const b = Number.parseInt(second || '0', 16);
  return a >= 0x2000 && a <= 0x3fff && a !== 0x2002 &&
    !(a === 0x2001 && (b <= 0x1ff || b === 0xdb8)) && !(a === 0x3fff && b < 0x1000);
};

export const safeDomainLookupName = (name: string): boolean => !privateNetworkHostname(name);
