import { BlockList, isIPv6 } from 'node:net';
import type { NextFunction, Response } from 'express';
import type { Logger } from 'pino';
import type { AppRequest } from './request.js';

const PRIVATE = new BlockList();
for (const [net, prefix] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['100.64.0.0', 10]] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv4');
}
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addAddress('::1', 'ipv6');

const WINDOW = 200;
const QUIET_MS = 3_600_000;

/**
 * With TRUST_PROXY_HOPS too low, the API takes a proxy's address for everybody's, and one person's
 * failed sign-ins then count for all. That shows as most requests coming from one private address.
 */
export function proxyCheck(logger: Pick<Logger, 'warn'>, now: () => number = Date.now) {
  const seen = new Map<string, number>();
  let total = 0;
  let quietUntil = 0;
  return (request: Pick<AppRequest, 'ip' | 'path'>, _response: Response, next: NextFunction): void => {
    next();
    const { ip } = request;
    // Health checks do come from inside.
    if (!ip || request.path.startsWith('/health')) return;
    seen.set(ip, (seen.get(ip) ?? 0) + 1);
    if (++total < WINDOW) return;
    const [address, count] = [...seen].reduce((most, entry) => (entry[1] > most[1] ? entry : most));
    seen.clear();
    total = 0;
    if (count <= WINDOW / 2 || !PRIVATE.check(address, isIPv6(address) ? 'ipv6' : 'ipv4') || now() < quietUntil) return;
    quietUntil = now() + QUIET_MS;
    logger.warn({ address }, 'most requests come from one private address: TRUST_PROXY_HOPS may be too low');
  };
}
