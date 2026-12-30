/** What a visitor is called: the name the site gave them, then its id for them,
 *  then their email. Null for an anonymous one. */
export function visitorName(visitor: {
    readonly distinctId: string | null;
    readonly email: string | null;
    readonly traits?: Readonly<Record<string, unknown>>;
}): string | null {
    const named = visitor.traits?.name;
    return (typeof named === "string" && named.trim()) || visitor.distinctId || visitor.email || null;
}
