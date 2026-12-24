/**
 * Which of Polaris's own release images an update left behind.
 *
 * Every published image is also reachable under a tag or a repository path that
 * carries the commit it was built from (`polaris-dashboard:3f9c2ab`,
 * `polaris-dashboard-3f9c2ab:latest`). Nothing ever referred to one again once
 * the release after it was running, and none of the prunes Polaris runs touched
 * them: they are tagged, so not dangling, and an image prune that took tagged
 * images would also take the one a rollback needs. They piled up, a few GB each.
 *
 * The rule, kept deliberately narrow:
 *
 * - Only Polaris's own repositories (`ghcr.io/fjrg2007/polaris-*`). Anything an
 *   operator pulled or built is never a candidate.
 * - Only images whose every tag carries a commit sha. A moving tag (`latest`)
 *   is the release in use and is never removed here.
 * - Releases are grouped by what is left once the sha is taken out of the
 *   reference, newest first. The two newest of a group stay: the one running and
 *   the one before it, which is what a rollback restores.
 * - Never an image a container is on, running or stopped, nor one younger than
 *   the grace period (a pull in flight has no container yet).
 *
 * It only chooses; `superseded-images-run` removes, one named image at a time,
 * and only when the administrator asks. Pure.
 */

/** The registry namespace Polaris publishes its own images under. */
export const OWN_IMAGE_PREFIX = "ghcr.io/fjrg2007/polaris-";

/** Releases of one image that stay besides anything in use: the newest is the
 *  one running, the next one is the rollback. */
export const KEEP_RELEASES = 2;

/** An image younger than this is left alone whatever else is true of it. */
export const GRACE_MS = 2 * 60 * 60_000;

/** One image as `/system/df` reports it, narrowed to what the rule reads. */
export interface DfImageRecord {
    readonly id: string;
    readonly tags: readonly string[];
    /** Unix seconds. */
    readonly created: number;
    readonly size: number;
}

export interface SupersededImage {
    readonly id: string;
    readonly tags: readonly string[];
    readonly size: number;
}

/** A commit sha as it appears in a reference: 7 to 40 hex characters holding
 *  at least one letter and one digit, between separators. */
const SHA_SEGMENT = /(^|[-_.:/])([0-9a-f]{7,40})(?=$|[-_.:/])/g;

function isSha(token: string): boolean {
    return /[a-f]/.test(token) && /[0-9]/.test(token);
}

/** The reference with its sha taken out (`<sha>` in its place), or null when it
 *  carries none. Pure. */
export function shaFamily(ref: string): string | null {
    let found = false;
    const family = ref.replace(SHA_SEGMENT, (match, lead: string, token: string) => {
        if (!isSha(token)) return match;
        found = true;
        return `${lead}<sha>`;
    });
    return found ? family : null;
}

/** Whether a reference is one of Polaris's own. Exact namespace prefix, so a
 *  look-alike registry or a different owner never matches. */
export function isOwnImageRef(ref: string): boolean {
    return ref.startsWith(OWN_IMAGE_PREFIX) && !/[\s]/.test(ref);
}

/**
 * The superseded releases among `images`.
 *
 * `inUseIds` is every image id a container is on, from the container list, not
 * from the df count: an unmeasured count reads as zero and would offer the
 * running image.
 */
export function selectSupersededImages(
    images: readonly DfImageRecord[],
    inUseIds: ReadonlySet<string>,
    now: number,
    graceMs: number = GRACE_MS
): SupersededImage[] {
    const groups = new Map<string, DfImageRecord[]>();
    for (const image of images) {
        const tags = image.tags.filter((tag) => tag && tag !== "<none>:<none>");
        if (tags.length === 0 || !tags.every(isOwnImageRef)) continue;
        const families = tags.map(shaFamily);
        // One moving tag on it and it is a release in use, not a leftover.
        if (families.some((family) => family === null)) continue;
        const key = families[0] as string;
        groups.set(key, [...(groups.get(key) ?? []), { ...image, tags }]);
    }

    const out: SupersededImage[] = [];
    for (const members of groups.values()) {
        const newestFirst = [...members].sort((a, b) => b.created - a.created);
        for (const image of newestFirst.slice(KEEP_RELEASES)) {
            if (inUseIds.has(image.id)) continue;
            if (!(image.created > 0) || now - image.created * 1000 < graceMs) continue;
            out.push({ id: image.id, tags: image.tags, size: Math.max(0, image.size || 0) });
        }
    }
    return out.sort((a, b) => b.size - a.size);
}

/** What removing them would give back, at most: layers shared with an image
 *  that stays are not freed, which is why it is shown as "up to". */
export function supersededBytes(list: readonly SupersededImage[]): number {
    return list.reduce((total, image) => total + image.size, 0);
}
