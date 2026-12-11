/**
 * Which Polaris wrote a public DNS record, kept on the record itself.
 *
 * Two installs can share one Cloudflare account - a second box set up for someone
 * else, with the owner's token pasted in while testing - and both follow their public
 * address. Without a mark, the second would repoint the first one's names to its own
 * line. So every A record Polaris writes carries `polaris-instance:<id>` in its
 * Cloudflare comment (the record field the API documents for free text, 100
 * characters on every plan: https://developers.cloudflare.com/dns/manage-dns-records/reference/record-attributes/),
 * and the follower never edits one that carries another instance's id.
 */

import { ensureInstanceIdentity } from "@/lib/instance-identity";

const PREFIX = "polaris-instance:";
/** The free plan's comment limit. */
const COMMENT_MAX = 100;
const TAG = /polaris-instance:([A-Za-z0-9_-]+)/;

/** The tag for an instance id. Pure. */
export function instanceTag(id: string): string {
    return `${PREFIX}${id}`;
}

/** The instance tag a record comment carries, or null when it carries none. Pure. */
export function taggedInstance(comment: string | null | undefined): string | null {
    const match = TAG.exec(comment ?? "");
    return match?.[1] ? instanceTag(match[1]) : null;
}

/**
 * The comment to write so the record carries `tag`: whatever the operator wrote
 * there is kept, any other instance tag replaced. Pure.
 */
export function commentWithTag(comment: string | null | undefined, tag: string): string {
    const kept = (comment ?? "").replace(new RegExp(TAG.source, "g"), "").trim();
    const room = COMMENT_MAX - tag.length - 1;
    return kept ? `${kept.slice(0, Math.max(0, room)).trim()} ${tag}` : tag;
}

/** This instance's tag, or null when its identity cannot be read. */
export async function ownInstanceTag(): Promise<string | null> {
    const identity = await ensureInstanceIdentity().catch(() => null);
    return identity ? instanceTag(identity.id) : null;
}
