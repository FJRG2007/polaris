/**
 * The shape the permission picker draws an app's scopes in: split by what part
 * of the app they reach (`hospitality.menu.read` and `hospitality.menu.write`
 * are both the menu), and set as a whole with one choice - full, read only, or
 * none - per app and per part.
 *
 * Nothing new is stored. A choice is a name for a set of scopes, so a credential
 * keeps exactly the scopes it was given, and one set by hand that no choice
 * describes reads as custom rather than being rewritten.
 *
 * A dangerous scope (moves money, removes records, changes how the app runs) is
 * never picked by "full": it is kept when it was already held and otherwise
 * needs its own box, so nobody hands it over by choosing the broad option.
 *
 * Client-safe and pure; the picker and its tests read it.
 */

export type AppChoice = "full" | "read" | "none" | "custom";

/** What a caller knows about a scope that the choices depend on. */
export interface ScopeTraits<S extends string> {
    /** Whether the scope changes something rather than only reading. */
    readonly isWrite: (scope: S) => boolean;
    /** Whether the scope is kept out of "full" and needs its own box. */
    readonly isDangerous: (scope: S) => boolean;
}

/** One part of an app: its name segment ("" for what has no part of its own)
 *  and its scopes, reads first, in the order they were offered. */
export interface DomainGroup<S extends string> {
    readonly domain: string;
    readonly scopes: readonly S[];
}

/** Last segments that name an action on the app as a whole, not a part of it. */
const VERBS = new Set(["read", "write", "view", "use", "manage", "edit", "open"]);

/** A scope that only reads, going by its name, when the caller knows no better. */
export function readsByName(scope: string): boolean {
    return /\.(read|view)$/.test(scope);
}

/**
 * The part of an app a scope reaches: the segments between the app and the
 * action (`hospitality.menu.read` -> `menu`), or the last segment when it names
 * a thing rather than an action (`hospitality.refunds` -> `refunds`). A scope
 * on the app as a whole (`crm.use`) has none.
 */
export function scopeDomain(scope: string): string {
    const parts = scope.split(".");
    if (parts.length >= 3) return parts.slice(1, -1).join(".");
    const last = parts[1];
    if (parts.length === 2 && last !== undefined && !VERBS.has(last)) return last;
    return "";
}

/**
 * An area's scopes by part, in the order the parts first appear. A part with a
 * single scope is not worth a heading of its own: those are gathered into one
 * group with the domain "", drawn last.
 */
export function domainGroups<S extends string>(
    scopes: readonly S[],
    isWrite: (scope: S) => boolean
): DomainGroup<S>[] {
    const byDomain = new Map<string, S[]>();
    for (const scope of scopes) {
        const domain = scopeDomain(scope);
        const list = byDomain.get(domain);
        if (list) list.push(scope);
        else byDomain.set(domain, [scope]);
    }
    const groups: DomainGroup<S>[] = [];
    const rest: S[] = [];
    for (const [domain, list] of byDomain) {
        if (domain === "" || list.length < 2) rest.push(...list);
        else groups.push({ domain, scopes: readsFirst(list, isWrite) });
    }
    if (rest.length > 0) groups.push({ domain: "", scopes: rest });
    return groups;
}

function readsFirst<S extends string>(scopes: readonly S[], isWrite: (scope: S) => boolean): S[] {
    return [...scopes.filter((scope) => !isWrite(scope)), ...scopes.filter((scope) => isWrite(scope))];
}

/** The choices that mean something for these scopes: "read only" only when
 *  there is both something to read and something to change, "full" only when
 *  something is not dangerous. */
export function choicesFor<S extends string>(scopes: readonly S[], traits: ScopeTraits<S>): AppChoice[] {
    const safe = scopes.filter((scope) => !traits.isDangerous(scope));
    const reads = scopes.filter((scope) => !traits.isWrite(scope));
    const choices: AppChoice[] = [];
    if (safe.length > 0) choices.push("full");
    if (reads.length > 0 && reads.length < scopes.length) choices.push("read");
    choices.push("none");
    return choices;
}

/**
 * What these scopes amount to, given everything the credential carries
 * (`effective`, implied scopes included). "full" holds every scope that is not
 * dangerous, whatever the dangerous ones are; "read" holds every read and no
 * change; anything else held is "custom".
 */
export function appChoice<S extends string>(
    scopes: readonly S[],
    effective: ReadonlySet<S>,
    traits: ScopeTraits<S>
): AppChoice {
    const held = scopes.filter((scope) => effective.has(scope));
    if (held.length === 0) return "none";
    const safe = scopes.filter((scope) => !traits.isDangerous(scope));
    if (safe.length > 0 && safe.every((scope) => effective.has(scope))) return "full";
    const reads = scopes.filter((scope) => !traits.isWrite(scope));
    if (reads.length > 0 && reads.every((scope) => effective.has(scope)) && held.every((scope) => !traits.isWrite(scope))) {
        return "read";
    }
    return "custom";
}

/**
 * `selected` with these scopes set to `choice`; every other scope is kept as it
 * was. "full" keeps the dangerous scopes already held and adds none; "read" and
 * "none" take them away with the rest.
 */
export function withAppChoice<S extends string>(
    selected: readonly S[],
    scopes: readonly S[],
    choice: Exclude<AppChoice, "custom">,
    traits: ScopeTraits<S>
): S[] {
    const own = new Set(scopes);
    const kept = selected.filter((scope) => !own.has(scope));
    const added =
        choice === "full"
            ? scopes.filter((scope) => !traits.isDangerous(scope) || selected.includes(scope))
            : choice === "read"
              ? scopes.filter((scope) => !traits.isWrite(scope))
              : [];
    return [...kept, ...added.filter((scope) => !kept.includes(scope))];
}
