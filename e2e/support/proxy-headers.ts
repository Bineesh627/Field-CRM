/** The headers the production proxy adds in one location, read from its configuration. */
import { readFileSync } from 'node:fs';

export function proxyHeaders(location: '/' | '/field/' | '/portal/'): Record<string, string> {
  const conf = readFileSync(new URL('../../infrastructure/docker/nginx.conf', import.meta.url), 'utf8');
  const block = conf.split(`location ${location} {`)[1]?.split('\n  }')[0] ?? '';
  const headers = Object.fromEntries(
    [...block.matchAll(/^\s*add_header\s+(\S+)\s+("[^"]*"|\S+)\s+always;/gm)]
      .map((match) => [match[1]!, match[2]!.replace(/^"|"$/g, '')]),
  );
  if (!headers['Content-Security-Policy']) throw new Error(`nginx.conf sets no Content-Security-Policy for ${location}`);
  return headers;
}
