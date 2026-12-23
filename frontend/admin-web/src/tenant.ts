export const BASE_DOMAIN: string =
  (import.meta.env['VITE_BASE_DOMAIN'] as string | undefined) ?? 'localhost';

/** Used only to choose which screens to show. The API decides the tenant for itself. */
export function tenantSlug(hostname: string, baseDomain = BASE_DOMAIN): string | null {
  if (!hostname.endsWith(`.${baseDomain}`)) return null;
  const label = hostname.slice(0, -(baseDomain.length + 1));
  return label && !label.includes('.') ? label : null;
}
