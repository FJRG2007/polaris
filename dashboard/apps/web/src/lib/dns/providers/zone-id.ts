/**
 * How a domain at another DNS host is told apart from one at Cloudflare, by its id
 * alone. Cloudflare's ids are 32 hexadecimal characters; the others start with `h-`.
 */

export const HOSTED_PREFIX = "h-";

/** Whether a zone is managed somewhere other than Cloudflare. */
export function isHostedElsewhere(zoneId: string): boolean {
    return zoneId.startsWith(HOSTED_PREFIX);
}

/** A zone id of either kind, checked before it is put in a request path. */
export const ZONE_ID = /^(?:[a-f0-9]{32}|h-[A-Za-z0-9_-]{1,1000})$/;

/** A record id: every host has its own shape, and all of them fit a path. */
export const RECORD_ID = /^[A-Za-z0-9_-]{1,1000}$/;
