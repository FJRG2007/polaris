/**
 * What @ and # can find, and how far the person typing is allowed to look.
 *
 * A mention picker is a search over other people's work, so it answers with the
 * same scope every other Tasks query uses: spaces this account reaches, teams of
 * organizations it belongs to, and its own pages and notes. Nothing here widens
 * access - naming something in a description does not grant it, and a task the
 * reader cannot open is a task they cannot mention either.
 *
 * The label is resolved once, here, and stored with the reference. A chip that
 * had to look its own name up would be a query per chip on every render.
 */

import { guardedLookup } from "@/lib/people/lookup-guard";
import { prisma, VISIBLE_USER } from "@polaris/db";
import * as core from "@polaris/core";
import { blockedBy } from "@/lib/blocks";
import type { Prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import * as access from "@/lib/tasks/access";
import { spaceGrantees } from "@/lib/tasks/space-service";
import { allowedBy } from "@/lib/privacy-service";
import { friendIds } from "@/lib/friends-service";
import { nicknamesFor } from "@/lib/contact-names";
import { memberOrgIds } from "@/lib/orgs/org-service";
import { conversationAudienceWhere } from "@/lib/chat/access";
import type { ReferenceKind } from "@/components/rich-text/references";
import type { DiscoveryPolicy } from "@/lib/discovery-policy";

/** One row of the picker. */
export interface MentionCandidate {
    readonly kind: ReferenceKind;
    readonly id: string;
    readonly label: string;
    /** The line underneath: which space a task is in, which organization owns a
     *  team. Empty when the label already says everything. */
    readonly detail: string;
    readonly image: string | null;
    /** A task's own handle, "PLR-42". The global search shows it beside the
     *  name, where the picker folds it into the detail line. */
    readonly reference?: string;
    /** Where it lives, on its own. The picker's detail line says the handle and
     *  the space together; a surface drawing the handle as a badge needs the
     *  other half without it. */
    readonly place?: string;
    /** Where a task stands, for surfaces that draw it rather than say it. */
    readonly status?: { readonly name: string; readonly color: string } | null;
}

/** One account, as a field that names people by their sign-in identity needs
 *  it: the picker shows the person, but what gets stored is what the server
 *  matches on later. */
export interface AccountCandidate {
    readonly id: string;
    readonly name: string;
    /** Null on an account that never set one; then the email is the identity. */
    readonly username: string | null;
    readonly email: string;
    readonly image: string | null;
}

/** How many of each kind one search returns, so a popup stays a popup. The
 *  global search asks for more, because a panel is not a popup. */
const PER_KIND = 6;

/** "PLR-42" and "42" both mean a number, which is how people quote a task. */
const REFERENCE_QUERY = /^([a-z]+)?-?(\d+)$/i;

/**
 * A case-insensitive "contains", spelled the way the engine underneath wants it.
 *
 * Postgres has to be told; SQLite's LIKE already ignores case for ASCII and
 * rejects being told, and the container-free local setup runs on SQLite. Typing
 * "ana" and being shown nothing because the account is called "Ana" is the whole
 * reason this is not just `{ contains }`.
 */
export function like(term: string) {
    return loadEnv().POLARIS_DB_PROVIDER === "sqlite"
        ? { contains: term }
        : { contains: term, mode: "insensitive" as const };
}

/**
 * Search everything one trigger offers.
 *
 * @param actor - The caller, already past the instance permission check.
 * @param kinds - What this trigger looks for: people and teams for @, work for #.
 * @param query - What has been typed after the trigger. Empty offers recents.
 * @param limit - Rows per kind. The default is what a popup can show.
 */
export async function searchMentions(
    actor: access.TaskActor,
    kinds: readonly ReferenceKind[],
    query: string,
    limit: number = PER_KIND,
    /** Where the caret is, when that changes who may be named. */
    where?: { readonly channelId?: string }
): Promise<MentionCandidate[]> {
    const term = query.trim();
    const wanted = new Set(kinds);
    const [people, teams, work] = await Promise.all([
        wanted.has("user")
            ? term
                ? guardedLookup(
                      actor,
                      { scope: "mention", term: core.normalizeLookupTerm(term).value },
                      () => searchPeople(actor, term, limit, where?.channelId),
                      (found) => found.length > 0
                  )
                : searchPeople(actor, term, limit, where?.channelId)
            : [],
        wanted.has("team") ? searchTeams(actor, term, limit) : [],
        wanted.has("task") || wanted.has("doc") || wanted.has("note")
            ? searchWork(actor, wanted, term, limit)
            : []
    ]);
    return [...people, ...teams, ...work];
}

/**
 * People this account already shares work with: whoever is on a space it
 * reaches, plus everyone on the roster of an organization it belongs to. An
 * instance admin sees everybody, the same way they do everywhere else.
 *
 * Inside a conversation it is the conversation instead - the people in the room,
 * as every messenger does it. Shared work is the wrong question there: two
 * people whose only connection is the direct message they are sitting in could
 * not name each other in it, and nothing said so. The room is also narrower than
 * the default for a guest of one channel, so this replaces the reach rather than
 * adding to it.
 */
async function searchPeople(
    actor: access.TaskActor,
    term: string,
    limit: number,
    channelId?: string
): Promise<MentionCandidate[]> {
    const contains = term ? like(term) : undefined;
    // The room as a filter the database applies, not a list of its people: a
    // space can hold a million, and this runs on every keystroke.
    const inRoom = channelId ? await conversationAudienceWhere({ id: actor.id }, channelId) : null;
    // Null means this account cannot reach that conversation - somebody typing
    // into a channel they were just removed from, or a bad id. Falling back to
    // the ordinary reach rather than refusing: a caret is not worth an error.
    const scope = inRoom ? null : actor.isAdmin ? null : await reachablePeople(actor);

    // The names this reader gave other people are theirs alone, and they are the
    // name this reader actually thinks in - so typing one has to find whoever it
    // belongs to. It cannot be a clause in the query below: a nickname lives in
    // another table, keyed by who gave it, so the ids are looked up first and
    // joined on. Still inside `scope`, because what somebody calls a person is
    // not a reason to be able to mention them.
    const named = contains
        ? await prisma.contactName.findMany({
              where: { ownerId: actor.id, nickname: contains },
              select: { subjectId: true },
              take: limit
          })
        : [];

    const users = await prisma.user.findMany({
        where: {
            ...(inRoom ? { AND: [inRoom] } : scope ? { id: { in: scope } } : {}),
            ...(contains
                ? {
                      OR: [
                          { name: contains },
                          { email: contains },
                          // The handle was shown under every name and matched by
                          // nothing: typing somebody's username found them only
                          // when it happened to be part of their display name.
                          { username: contains },
                          ...(named.length > 0
                              ? [{ id: { in: named.map((row) => row.subjectId) } }]
                              : [])
                      ]
                  }
                : {})
        },
        // Not the picture. Whatever an OAuth provider handed better-auth is one
        // of several sources for somebody's face, and the last word on which of
        // them wins belongs to the avatar route - which puts an upload first.
        // Read here, it silently outranked the photo the person had actually
        // chosen, and kept being drawn after they took it down.
        // The address is read only to tell whether it is what matched; it is never
        // part of the answer (`hiddenAddressMatches`).
        select: { id: true, name: true, username: true, email: true },
        orderBy: { name: "asc" },
        take: limit
    });
    const { hiddenAddressMatches } = await import("@/lib/people-search");
    const hidden = await hiddenAddressMatches(
        { id: actor.id, isAdmin: actor.isAdmin },
        term,
        users,
        new Set(named.map((row) => row.subjectId))
    );
    // Nobody this account has blocked. Only that direction: leaving out somebody
    // who blocked THEM would take a name out of a picker for a reason the person
    // typing is not allowed to be told, and a name that quietly vanishes is how
    // a block announces itself. Their own decision is a different matter - a
    // name you have shut out is not one to be offered as you type.
    const shut = await blockedBy(
        actor.id,
        users.map((user) => user.id)
    );

    // The handle under the name rather than the address. It is what tells two
    // people with the same name apart, it is public by design - it is how
    // somebody is mentioned and found - and it is not the thing a picker open to
    // everybody in the room should be handing out.
    // What this reader calls each of them. It leads, because it is the name they
    // think in - and the one they just typed to get here. The real name does not
    // disappear with it: a mention names somebody to a room that does not share
    // the nickname, so what everybody else will read stays on the line below.
    const calls = await nicknamesFor(
        actor.id,
        users.map((user) => user.id)
    );

    return users
        .filter((user) => !shut.has(user.id) && !hidden.has(user.id))
        .map((user) => {
            const nickname = calls.get(user.id);
            const real = user.name || handle(user.username);
            const under = user.name
                ? [user.name, handle(user.username)].filter(Boolean).join(" ")
                : handle(user.username);
            return {
                kind: "user" as const,
                id: user.id,
                label: nickname || real,
                detail: nickname ? under : user.name ? handle(user.username) : "",
                // Resolved from the id, like every other face in Polaris.
                image: null
            };
        });
}

/** Somebody's handle, written the way it is elsewhere, or nothing. */
function handle(username: string | null): string {
    return username ? `@${username}` : "";
}

/**
 * The same people, for a field that stores an identity rather than a mention.
 *
 * A drop point's allowlist, a successor, somebody being given a server: all of
 * them are matched later by username or email, so the picker has to hand back
 * the identity and not the id. The reach is the one above plus the two ways the
 * friend search finds somebody: a friend, by part of their name or handle, and
 * anybody else by what the operator's discovery policy allows - by default their
 * whole username. Both of those pass the person's own "who can find me" and
 * every block, exactly as they do there (`people-search.ts`). Naming an account
 * in a field does not make it visible, and a picker that offered the whole
 * instance would be a user directory nobody agreed to publish.
 *
 * @param actor - The caller, already past the permission check.
 * @param query - What has been typed. Empty offers the first names in reach.
 * @param limit - Rows to return. The default is what a popup can show.
 */
export async function searchAccounts(
    actor: access.TaskActor,
    query: string,
    limit: number = PER_KIND
): Promise<AccountCandidate[]> {
    const term = query.trim();
    if (!term) return accountsMatching(actor, term, limit);
    return guardedLookup(
        actor,
        { scope: "picker", term: core.normalizeLookupTerm(term).value },
        () => accountsMatching(actor, term, limit),
        (found) => found.length > 0
    );
}

async function accountsMatching(
    actor: access.TaskActor,
    term: string,
    limit: number
): Promise<AccountCandidate[]> {
    const contains = term ? like(term) : undefined;
    const search = await import("@/lib/people-search");
    return accountsInReach(
        actor,
        {
            colleagues: contains
                ? { OR: [{ name: contains }, { email: contains }, { username: contains }] }
                : {},
            term,
            // An empty box offers friends: they are the people this account
            // already chose, and the reason somebody opens a field like this.
            others: (friends, policy) => {
                if (!term) return friends.length > 0 ? { id: { in: friends } } : null;
                const matches = search.matchingPeople(term, friends, policy);
                return matches.OR.length > 0 ? matches : null;
            }
        },
        limit
    );
}

/**
 * The same people as `searchAccounts`, asked by id rather than by what was
 * typed: which of these accounts this one may pick. One question for any number
 * of ids, so a caller checking a list never searches by address and never
 * misses somebody whose address is inside another's. Colleagues and friends
 * only: a stranger the search found by their username is not reachable by id.
 *
 * @param actor - The caller, already past the permission check.
 * @param ids - The accounts in question.
 */
export async function accountsByIdInReach(
    actor: access.TaskActor,
    ids: readonly string[]
): Promise<AccountCandidate[]> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return [];
    return accountsInReach(
        actor,
        {
            colleagues: { id: { in: wanted } },
            // A friend, never a stranger: by id there is no typed text to hold
            // the discovery policy against, and an id says nothing about what
            // the caller knew - one resolved from a typed address would find
            // somebody the policy keeps unfindable by address.
            others: (friends) => {
                const ids = wanted.filter((id) => friends.includes(id));
                return ids.length > 0 ? { id: { in: ids } } : null;
            }
        },
        wanted.length
    );
}

/** What one question for accounts matches: among the people this account
 *  works with, and - built from its friends and the instance's discovery
 *  policy - among everybody else, or nobody else when null. */
interface AccountMatch {
    readonly colleagues: Prisma.UserWhereInput;
    /** What was typed, when anything was: who it found by an address or a
     *  number is held to that setting rather than to "who can find me". */
    readonly term?: string;
    readonly others: (friends: string[], policy: DiscoveryPolicy) => Prisma.UserWhereInput | null;
}

/** The accounts matching `match` that `actor` reaches, as identities. */
async function accountsInReach(
    actor: access.TaskActor,
    match: AccountMatch,
    limit: number
): Promise<AccountCandidate[]> {
    const select = { id: true, name: true, username: true, email: true } as const;
    let users: { id: string; name: string; username: string | null; email: string }[];
    if (actor.isAdmin) {
        users = await prisma.user.findMany({
            where: match.colleagues,
            select,
            orderBy: { name: "asc" },
            take: limit
        });
    } else {
        const search = await import("@/lib/people-search");
        const [scope, friends, policy] = await Promise.all([
            reachablePeople(actor),
            friendIds(actor.id),
            search.discoveryPolicy()
        ]);
        const colleagues = new Set(scope);
        const strangerFriends = [...friends].filter((id) => !colleagues.has(id));
        const others = match.others(strangerFriends, policy);
        const found = await prisma.user.findMany({
            where: {
                OR: [
                    { AND: [{ id: { in: scope } }, match.colleagues] },
                    ...(others ? [{ AND: [{ id: { notIn: scope } }, VISIBLE_USER, others] }] : [])
                ]
            },
            select,
            orderBy: { name: "asc" },
            // Room for the ones the filter below leaves out, the way the friend
            // search leaves room.
            take: others ? Math.max(limit, Math.min(limit * 4, 40)) : limit
        });
        // Somebody outside the people this account works with is offered only
        // if they let this account find them and neither has blocked the other.
        const findable = await search.findableBy(
            actor.id,
            found.filter((user) => !colleagues.has(user.id)).map((user) => user.id),
            match.term ? { term: match.term, friends: strangerFriends, policy } : undefined
        );
        // A colleague matched by part of an address they keep from this account
        // is not one the search may answer with.
        const hidden = await search.hiddenAddressMatches(
            { id: actor.id, isAdmin: false },
            match.term ?? "",
            found.filter((user) => colleagues.has(user.id))
        );
        users = found
            .filter((user) => (colleagues.has(user.id) && !hidden.has(user.id)) || findable.has(user.id))
            .slice(0, limit);
    }

    // The address comes back only from somebody who shows it to this account.
    // These fields store "a username or an address" and the handle is the one
    // everybody has, so hiding the address costs the picker nothing - and an
    // account with neither is left out, since there would be nothing to store.
    const contacts = await allowedBy(
        { id: actor.id, isAdmin: actor.isAdmin },
        "email",
        users.map((user) => user.id)
    );
    return users
        .map((user) => ({
            id: user.id,
            name: user.name || handle(user.username),
            username: user.username,
            email: contacts.has(user.id) ? user.email : "",
            image: null
        }))
        .filter((candidate) => candidate.username || candidate.email);
}

/** The ids of everybody reachable, resolved once for the query above. */
async function reachablePeople(actor: access.TaskActor): Promise<string[]> {
    const scope = await access.visibleScope(actor);
    const spaceIds = access.scopeSpaceIds(scope);
    const orgIds = await memberOrgIds(actor.id);
    const [granted, roster] = await Promise.all([
        // Whoever the spaces in reach were handed to - people, teams and roles,
        // on the space or a folder in it - read from the grants the share dialog
        // writes, which is the only place Tasks keeps that now.
        spaceGrantees(spaceIds),
        // A restricted member is on the roster for whoever runs it, and on
        // nobody else's - so not somebody the rest of it can name either.
        prisma.organizationMember.findMany({
            where: { orgId: { in: orgIds }, restricted: false },
            select: { userId: true }
        })
    ]);
    return [
        actor.id,
        ...granted,
        ...roster.map((row) => row.userId)
    ];
}

/** Teams are an organization's groups, so the roster is the boundary. */
async function searchTeams(
    actor: access.TaskActor,
    term: string,
    limit: number
): Promise<MentionCandidate[]> {
    const orgIds = await memberOrgIds(actor.id);
    if (orgIds.length === 0 && !actor.isAdmin) return [];
    const teams = await prisma.team.findMany({
        where: {
            ...(actor.isAdmin ? {} : { orgId: { in: orgIds } }),
            ...(term ? { name: like(term) } : {})
        },
        select: { id: true, name: true, org: { select: { name: true } } },
        orderBy: { name: "asc" },
        take: limit
    });
    return teams.map((team) => ({
        kind: "team" as const,
        id: team.id,
        label: team.name,
        detail: team.org.name,
        image: null
    }));
}

/**
 * The names behind a set of addresses.
 *
 * Used when a link is pasted rather than picked: the address is in the URL, the
 * name is not. Anything the caller cannot reach comes back without a name rather
 * than as an error, so a paste never turns into a permission message - the chip
 * simply keeps saying what was pasted.
 */
export async function resolveReferences(
    actor: access.TaskActor,
    targets: readonly { kind: ReferenceKind; id: string }[]
): Promise<Record<string, string>> {
    if (targets.length === 0) return {};
    const idsOf = (kind: ReferenceKind) =>
        targets.filter((target) => target.kind === kind).map((target) => target.id);
    const scope = await access.visibleScope(actor);

    const [users, teams, tasks, docs, notes] = await Promise.all([
        prisma.user.findMany({
            where: { id: { in: idsOf("user") } },
            select: { id: true, name: true, username: true }
        }),
        prisma.team.findMany({
            where: { id: { in: idsOf("team") } },
            select: { id: true, name: true }
        }),
        prisma.task.findMany({
            where: { AND: [{ id: { in: idsOf("task") } }, access.scopeTaskWhere(scope)] },
            select: { id: true, name: true }
        }),
        prisma.taskDoc.findMany({
            where: {
                id: { in: idsOf("doc") },
                OR: [
                    { spaceId: { in: access.scopeSpaceIds(scope) } },
                    { spaceId: null, createdById: actor.id }
                ]
            },
            select: { id: true, title: true }
        }),
        prisma.note.findMany({
            where: { id: { in: idsOf("note") }, userId: actor.id },
            select: { id: true, title: true }
        })
    ]);

    const labels: Record<string, string> = {};
    for (const user of users) labels[`user/${user.id}`] = user.name || handle(user.username);
    for (const team of teams) labels[`team/${team.id}`] = team.name;
    for (const task of tasks) labels[`task/${task.id}`] = task.name;
    for (const doc of docs) labels[`doc/${doc.id}`] = doc.title;
    for (const note of notes) labels[`note/${note.id}`] = note.title;
    // Events belong to the Calendar app, which names the ones this reader may
    // read and says nothing about the rest.
    const events = idsOf("event");
    if (events.length > 0) {
        const { eventTitlesFor } = await import("@/lib/app-extensions/registry");
        for (const [id, title] of Object.entries(await eventTitlesFor(actor.id, events))) {
            labels[`event/${id}`] = title;
        }
    }
    return labels;
}

/** Tasks, pages and notes, each inside what this account already reads. */
async function searchWork(
    actor: access.TaskActor,
    wanted: ReadonlySet<ReferenceKind>,
    term: string,
    limit: number
): Promise<MentionCandidate[]> {
    const scope = await access.visibleScope(actor);
    const spaceIds = access.scopeSpaceIds(scope);
    const numbered = REFERENCE_QUERY.exec(term);
    const contains = term ? like(term) : undefined;

    const [tasks, docs, notes] = await Promise.all([
        wanted.has("task")
            ? prisma.task.findMany({
                  where: {
                      AND: [
                          access.scopeTaskWhere(scope),
                          { archived: false },
                          term
                              ? {
                                    OR: [
                                        { name: contains },
                                        ...(numbered ? [{ number: Number(numbered[2]) }] : [])
                                    ]
                                }
                              : {}
                      ]
                  },
                  select: {
                      id: true,
                      name: true,
                      number: true,
                      space: { select: { name: true, prefix: true } },
                      status: { select: { name: true, color: true } }
                  },
                  orderBy: { updatedAt: "desc" },
                  take: limit
              })
            : [],
        wanted.has("doc")
            ? prisma.taskDoc.findMany({
                  where: {
                      archived: false,
                      OR: [{ spaceId: { in: spaceIds } }, { spaceId: null, createdById: actor.id }],
                      ...(term ? { title: contains } : {})
                  },
                  select: { id: true, title: true, space: { select: { name: true } } },
                  orderBy: { updatedAt: "desc" },
                  take: limit
              })
            : [],
        wanted.has("note")
            ? prisma.note.findMany({
                  where: {
                      userId: actor.id,
                      archived: false,
                      ...(term ? { title: contains } : {})
                  },
                  select: { id: true, title: true },
                  orderBy: { updatedAt: "desc" },
                  take: limit
              })
            : []
    ]);

    return [
        ...tasks.map((task) => ({
            kind: "task" as const,
            id: task.id,
            label: task.name,
            detail: `${core.taskReference(task.space.prefix, task.number)} in ${task.space.name}`,
            image: null,
            reference: core.taskReference(task.space.prefix, task.number),
            place: task.space.name,
            status: task.status ? { name: task.status.name, color: task.status.color } : null
        })),
        ...docs.map((doc) => ({
            kind: "doc" as const,
            id: doc.id,
            label: doc.title,
            detail: doc.space?.name ?? "Page",
            image: null
        })),
        ...notes.map((note) => ({
            kind: "note" as const,
            id: note.id,
            label: note.title,
            detail: "Note",
            image: null
        }))
    ];
}
