/**
 * Finding a person on this instance.
 *
 * One search behind every picker that names somebody - a conversation, a friend
 * request - because the rule about who may be found is a privacy rule and must
 * not have two copies. What differs between the callers is one question: whether
 * the person also has to be able to receive a message.
 *
 * **Nothing is listed.** An empty box answers with an empty list, and so does a
 * single letter: a picker that fills itself with everybody on the instance the
 * moment it opens is a user directory, and an instance is not always a company
 * where everybody may know everybody.
 *
 * **Only friends autocomplete.** A few letters find a friend by their name or
 * their handle; anybody else is found only by what the operator's discovery
 * policy allows (`discovery-policy.ts`) - by default, typing their whole
 * username. A partial match on strangers is a directory with extra steps - two
 * letters at a time, it lists every account on the instance - which is why it is
 * an instance decision and off unless somebody turns it on.
 */

import * as core from "@polaris/core";
import { prisma, VISIBLE_USER } from "@polaris/db";
import type { Prisma } from "@polaris/db";
import { blockedBetween } from "@/lib/blocks";
import { friendIds } from "@/lib/friends-service";
import { allowedBy, discoverableBy } from "@/lib/privacy-service";
import { getSetting, setSetting } from "@/lib/setting-store";
import { like } from "@/lib/rich-text/mention-service";
import { guardedLookup } from "@/lib/people/lookup-guard";
import {
    DEFAULT_DISCOVERY_POLICY,
    DISCOVERY_POLICY_KEY,
    readDiscoveryPolicy,
    type DiscoveryPolicy
} from "@/lib/discovery-policy";

/**
 * The fewest characters that count as looking for somebody.
 *
 * Two, because one letter is not a search - it is the first page of a directory,
 * and paging a directory is what nobody here has agreed to.
 */
export const SHORTEST_SEARCH = 2;

export interface FoundPeople {
    readonly people: { id: string; name: string }[];
    /**
     * How many the searcher was allowed to find but cannot use here - today,
     * accounts without the chat. Never counts anybody privacy kept back: a
     * number is also an answer, and "3 accounts you may not know about matched"
     * is the answer the setting exists to withhold.
     */
    readonly withheld: number;
}

/** The operator's discovery policy, with the defaults for anything unset. */
export async function discoveryPolicy(): Promise<DiscoveryPolicy> {
    return readDiscoveryPolicy(await getSetting(DISCOVERY_POLICY_KEY));
}

export async function setDiscoveryPolicy(policy: DiscoveryPolicy): Promise<void> {
    await setSetting(DISCOVERY_POLICY_KEY, JSON.stringify(policy));
}

/** Who may be found by the identifier that matched them - each its own setting. */
type FindingField = "findByEmail" | "findByPhone";

/**
 * The contact `term` is, when the operator's policy lets it find somebody: a
 * whole email address or a whole phone number, never both, and never part of
 * either. The number is read with the same normalizer it is stored with, so
 * "+34 600 11 12 22" is the stored "+34600111222" and "600111" is nothing.
 */
function contactMatches(
    term: string,
    policy: DiscoveryPolicy
): { field: FindingField; where: Prisma.UserWhereInput[] } | null {
    if (term.length < SHORTEST_SEARCH) return null;
    if (policy.emailExact && term.includes("@", 1)) {
        return { field: "findByEmail", where: addressMatches(term.toLowerCase()) };
    }
    if (policy.phoneExact) {
        const phone = core.phoneShapeField.safeParse(term);
        // Only a confirmed number: an unconfirmed one may be a typo for
        // somebody else's, and would hand them this account.
        if (phone.success) {
            return {
                field: "findByPhone",
                where: [{ phones: { some: { phone: phone.data, verifiedAt: { not: null } } } }]
            };
        }
    }
    return null;
}

/** How `term` may match a stranger by their username or name, by the policy. */
function identityMatches(term: string, policy: DiscoveryPolicy): Prisma.UserWhereInput[] {
    if (term.length < SHORTEST_SEARCH) return [];
    // Usernames are stored lowercased, so an exact match is a plain equality.
    const handle = term.replace(/^@/, "").toLowerCase();
    return [
        ...(policy.usernameExact && handle ? [{ username: handle }] : []),
        ...(policy.usernamePartial && handle.length >= SHORTEST_SEARCH
            ? [{ username: like(handle) }]
            : []),
        ...(policy.namePartial ? [{ name: like(term) }] : [])
    ];
}

/**
 * How `term` may match somebody who is neither a friend nor a colleague, by the
 * operator's policy. Nothing under `SHORTEST_SEARCH` characters, and nothing
 * partial on fewer than that either, so a single letter after "@" is not a page
 * of the directory.
 *
 * The address and the number only ever as a whole, and only to find - whether
 * either is printed back is still the account's own setting, decided by
 * whoever renders it.
 */
export function strangerMatches(term: string, policy: DiscoveryPolicy): Prisma.UserWhereInput[] {
    return [...identityMatches(term, policy), ...(contactMatches(term, policy)?.where ?? [])];
}

/** An account by its main address or one it added and proved, as a whole. */
function addressMatches(address: string): Prisma.UserWhereInput[] {
    return [
        { email: address },
        { emails: { some: { email: address, verifiedAt: { not: null } } } }
    ];
}

/** A friend by any part of their name or handle. */
function friendMatches(term: string, friends: readonly string[]): Prisma.UserWhereInput[] {
    const contains = like(term);
    return friends.length > 0
        ? [{ id: { in: [...friends] }, OR: [{ name: contains }, { username: contains }] }]
        : [];
}

/**
 * Who a search for `term` may match: a friend by any part of their name or
 * handle, and anybody else only by what the discovery policy allows - by
 * default their whole username.
 */
export function matchingPeople(
    term: string,
    friends: readonly string[],
    policy: DiscoveryPolicy = DEFAULT_DISCOVERY_POLICY
): { OR: Prisma.UserWhereInput[] } {
    return { OR: [...friendMatches(term, friends), ...strangerMatches(term, policy)] };
}

/** What a search was, so each account is held to the setting for the way it
 *  was found. */
export interface SearchedFor {
    readonly term: string;
    /** The friends the search matched by part of a name, as `matchingPeople`. */
    readonly friends: readonly string[];
    readonly policy: DiscoveryPolicy;
}

/** Which of `ids` also match `where`, in one read. */
async function idsMatching(
    ids: readonly string[],
    where: Prisma.UserWhereInput[]
): Promise<string[]> {
    if (ids.length === 0 || where.length === 0) return [];
    const rows = await prisma.user.findMany({
        where: { id: { in: [...ids] }, OR: where },
        select: { id: true }
    });
    return rows.map((row) => row.id);
}

/**
 * Which of these accounts `viewerId` may be shown: the account's own setting
 * for the way it was found allows it, and there is no block between the two in
 * either direction.
 *
 * Found by username or name, that is "who can find me" (`discoverable`); found
 * by the whole address or number, it is `findByEmail` or `findByPhone` instead.
 * One never stands in for the other: somebody findable by username and not by
 * address is not returned for their address, and the other way round. Without
 * `search` every account is held to `discoverable`, as before there were two.
 *
 * The second half of every people search, kept here so a field that names
 * somebody and the friend search cannot drift apart. A block is read in both
 * directions and as absence rather than refusal - see `findPeople`.
 */
export async function findableBy(
    viewerId: string,
    userIds: readonly string[],
    search?: SearchedFor
): Promise<Set<string>> {
    const wanted = [...new Set(userIds)];
    if (wanted.length === 0) return new Set();
    const contact = search ? contactMatches(search.term, search.policy) : null;
    // Only a term that is an address or a number can have found somebody by
    // it; anything else was a username or a name, and costs nothing extra.
    const [byIdentity, byContact] =
        search && contact
            ? await Promise.all([
                  idsMatching(wanted, [
                      ...friendMatches(search.term, search.friends),
                      ...identityMatches(search.term, search.policy)
                  ]),
                  idsMatching(wanted, contact.where)
              ])
            : [wanted, []];
    const viewer = { id: viewerId, isAdmin: false };
    const [visible, reachable, blocked] = await Promise.all([
        discoverableBy(viewer, byIdentity),
        contact && byContact.length > 0
            ? allowedBy(viewer, contact.field, byContact)
            : Promise.resolve(new Set<string>()),
        blockedBetween(viewerId, wanted)
    ]);
    return new Set(
        wanted.filter((id) => (visible.has(id) || reachable.has(id)) && !blocked.has(id))
    );
}

export async function findPeople(
    viewer: { id: string },
    query: string,
    options: {
        /** Whether to leave out anybody who cannot receive a message. False for
         *  a friend request, which is not one. */
        readonly reachableOnly: boolean;
        /** Resolves the second filter, so this module does not have to know what
         *  a capability is. */
        readonly reachable?: (userIds: readonly string[]) => Promise<Set<string>>;
        readonly limit?: number;
    }
): Promise<FoundPeople> {
    const term = query.trim();
    if (term.length < SHORTEST_SEARCH) return { people: [], withheld: 0 };
    return guardedLookup(
        viewer,
        { scope: "picker", term: core.normalizeLookupTerm(term).value },
        async () => {
            const found = await peopleMatching(viewer, term, options);
            return {
                people: found.people.map((person) => ({ id: person.id, name: person.name })),
                withheld: found.withheld
            };
        },
        (found) => found.people.length > 0 || found.withheld > 0
    );
}

/** A person a search found, with what a picker draws beside the name. */
export interface MatchedPerson {
    readonly id: string;
    readonly name: string;
    readonly username: string | null;
    readonly image: string | null;
}

/**
 * The search behind `findPeople`, unguarded and with the handle and picture.
 *
 * Only for a caller already inside `guardedLookup` (the directory search, which
 * guards people and organizations as one lookup). Everything else calls
 * `findPeople`.
 */
export async function peopleMatching(
    viewer: { id: string },
    term: string,
    options: Parameters<typeof findPeople>[2]
): Promise<{ people: MatchedPerson[]; withheld: number }> {
    const limit = options.limit ?? 8;
    const [friends, policy] = await Promise.all([friendIds(viewer.id), discoveryPolicy()]);
    const found = await prisma.user.findMany({
        where: {
            id: { not: viewer.id },
            ...VISIBLE_USER,
            ...matchingPeople(term, [...friends], policy)
        },
        select: { id: true, name: true, username: true, image: true },
        orderBy: { name: "asc" },
        take: Math.min(limit * 4, 40)
    });

    // Findable first, then usable. The order matters for the count: somebody who
    // has hidden themselves is not "an account that cannot be written to", they
    // are not an account this search knows about at all.
    //
    // A block is read the same way rather than as a refusal, and in both
    // directions. Somebody who blocked this searcher is not a result they may
    // not use - they are not a result, and a count saying otherwise would be the
    // block announcing itself. Somebody this searcher blocked is left out for
    // the plainer reason that picking them would open a conversation their own
    // decision refuses to carry.
    const findable = await findableBy(
        viewer.id,
        found.map((person) => person.id),
        { term, friends: [...friends], policy }
    );
    const candidates = found.filter((person) => findable.has(person.id));

    const allowed =
        options.reachableOnly && options.reachable
            ? await options.reachable(candidates.map((person) => person.id))
            : null;
    const people = allowed ? candidates.filter((person) => allowed.has(person.id)) : candidates;

    return {
        people: people.slice(0, limit).map((person) => ({
            id: person.id,
            // The handle rather than the address when an account has no name.
            // A search that can be typed into by anybody is the last place to
            // hand one back.
            name: person.name || (person.username ? `@${person.username}` : "Somebody"),
            username: person.username,
            image: person.image
        })),
        withheld: candidates.length - people.length
    };
}

/**
 * Accounts an instance administrator is looking for, by name, email or username.
 *
 * Not the search above: an administrator already reads the whole directory, so
 * nobody's own say over who can find them applies here, and banned or disabled
 * accounts are found too - they are what a rule or a policy is often written
 * about. It is still a page of matches rather than a list of everybody. Only for
 * callers that have checked the caller is an administrator.
 */
export async function findAccountsAsAdmin(
    query: string,
    limit = 20
): Promise<{ id: string; name: string }[]> {
    const term = query.trim();
    if (term.length < SHORTEST_SEARCH) return [];
    const contains = like(term);
    return prisma.user.findMany({
        where: { OR: [{ name: contains }, { email: contains }, { username: contains }] },
        select: { id: true, name: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: Math.min(Math.max(limit, 1), 50)
    });
}

/**
 * The accounts a search found only through part of an address they do not show
 * this viewer - to be left out of what the search answers.
 *
 * A colleague is matched by any part of their name, handle or address, and the
 * address part is where a search becomes an oracle: typing "john.smith@" and
 * watching who stays on the list spells out an address its owner keeps hidden.
 * Found by the name, the handle or `alsoMatched` (a nickname the viewer gave),
 * an account stays; found by the address alone, it stays only when that account
 * shows its address to the viewer (`allowedBy`). Administrators read the whole
 * directory already and are not held to it.
 */
export async function hiddenAddressMatches(
    viewer: { readonly id: string; readonly isAdmin: boolean },
    term: string,
    users: readonly { id: string; name: string; username: string | null; email: string }[],
    alsoMatched: ReadonlySet<string> = new Set()
): Promise<Set<string>> {
    const needle = term.trim().toLowerCase();
    if (!needle || viewer.isAdmin) return new Set();
    const byAddressOnly = users.filter(
        (user) =>
            !alsoMatched.has(user.id) &&
            !user.name.toLowerCase().includes(needle) &&
            !(user.username ?? "").toLowerCase().includes(needle)
    );
    if (byAddressOnly.length === 0) return new Set();
    const shown = await allowedBy(
        { id: viewer.id, isAdmin: false },
        "email",
        byAddressOnly.map((user) => user.id)
    );
    return new Set(byAddressOnly.filter((user) => !shown.has(user.id)).map((user) => user.id));
}

/**
 * The one account a typed identifier names - their whole username, or a whole
 * email address they own - when the person asking may find them that way.
 *
 * Every field that adds somebody by what was typed goes through here, so none
 * of them answers "is there an account for this address?" for an account whose
 * owner said it may not be found by it. An account the viewer may not find is
 * answered exactly like no account at all - the same null, from the same read -
 * so the caller's next sentence cannot tell them apart either. Administrators
 * read the whole directory already and are not held to it.
 */
export async function resolveNamedAccount(
    /** `isAdmin` is read from the account when the caller does not have it. */
    viewer: { readonly id: string; readonly isAdmin?: boolean },
    identifier: string,
    options: {
        /** Leave the viewer's own account out of the read itself, for a field
         *  where naming yourself is not an answer at all: their own login then
         *  reads as nobody, not as them. */
        readonly excludeViewer?: boolean;
    } = {}
): Promise<{ id: string; name: string; username: string | null } | null> {
    const term = identifier.trim();
    if (!term) return null;
    return guardedLookup(
        viewer,
        { scope: "resolve", term: core.normalizeLookupTerm(term).value, exact: true },
        () => resolveUnguarded(viewer, term, options),
        (found) => found !== null
    );
}

async function resolveUnguarded(
    viewer: { readonly id: string; readonly isAdmin?: boolean },
    term: string,
    options: { readonly excludeViewer?: boolean }
): Promise<{ id: string; name: string; username: string | null } | null> {
    const lowered = term.toLowerCase();
    const handle = lowered.replace(/^@/, "");
    const email = lowered.includes("@", 1) ? lowered : null;
    const found = await prisma.user.findFirst({
        where: {
            ...(options.excludeViewer ? { NOT: { id: viewer.id } } : {}),
            OR: [
                { username: handle },
                ...(email ? addressMatches(email) : [])
            ]
        },
        select: { id: true, name: true, username: true }
    });
    if (!found) return null;
    if (found.id === viewer.id) return found;
    const isAdmin =
        viewer.isAdmin ??
        (await prisma.user.findUnique({ where: { id: viewer.id }, select: { isAdmin: true } }))
            ?.isAdmin === true;
    if (isAdmin) return found;
    const [friends, policy] = await Promise.all([friendIds(viewer.id), discoveryPolicy()]);
    // Held to the same rule as every search: by default a whole username finds
    // somebody, a whole address only when the policy and the account allow it.
    const findable = await findableBy(viewer.id, [found.id], {
        term,
        friends: [...friends],
        policy
    });
    return findable.has(found.id) ? found : null;
}

/**
 * The account a picker returned by id, when the person asking may find it.
 *
 * The other half of `resolveNamedAccount`, for a field whose list handed back
 * an id rather than a typed identifier. An id is not a search term, so the
 * account is held to its own "who can find me" setting and to blocks
 * (`findableBy` without a search); an account the viewer may not find reads as
 * no account, from the same guarded, constant-time lookup.
 */
export async function resolveAccountById(
    viewer: { readonly id: string; readonly isAdmin?: boolean },
    userId: string,
    options: { readonly excludeViewer?: boolean } = {}
): Promise<{ id: string; name: string; username: string | null } | null> {
    return guardedLookup(
        viewer,
        { scope: "resolve", term: `id:${userId}`, exact: true },
        async () => {
            if (options.excludeViewer && userId === viewer.id) return null;
            const found = await prisma.user.findFirst({
                where: { id: userId, ...VISIBLE_USER },
                select: { id: true, name: true, username: true }
            });
            if (!found || found.id === viewer.id || viewer.isAdmin) return found;
            const findable = await findableBy(viewer.id, [found.id]);
            return findable.has(found.id) ? found : null;
        },
        (found) => found !== null
    );
}
