/**
 * Whether a provider sells this subscription for coding tools alone.
 *
 * Alibaba's Coding Plan and Z.AI's GLM Coding Plan name the tools they may be
 * used in and may suspend one used elsewhere, which a chat is. Said where the
 * key is typed; using it stays the person's choice. Client-safe.
 */
export function soldForCoding(slug: string | null | undefined): boolean {
    return /(?:^|-)coding-plan(?:-|$)/.test(slug ?? "");
}
