/**
 * Filters as one list per owner: a person's filters, each applying to all of
 * their mailboxes or to a chosen set, and an organization's, applying to the
 * organization's mailboxes. The list's order is the order they run in.
 *
 * `rules.ts` is the half that runs them on arrival; this is the half the
 * filters table drives - listing, saving with a scope, ordering, sharing a copy
 * and moving filters in and out as a file.
 *
 * Who may do what:
 *
 * - **A person's filter** is changed only by that person, and only ever applies
 *   to mailboxes they hold. A mailbox named in its scope that is not theirs is
 *   refused, never silently dropped.
 * - **An organization's filter** is changed only by somebody who runs the
 *   organization's mail (`mail.manage`, the same check its mailbox register
 *   uses), applies only to the organization's mailboxes, and never moves,
 *   labels or forwards: it runs on mail its people hold and its managers cannot
 *   read. Its holders see it, read only.
 * - **A shared copy** never carries the sender's folders, labels, forwards or
 *   own addresses (`mailFilterShareCopy`), and is built here from the sender's
 *   filter every time it is read, so nothing the recipient sends is trusted.
 */

import { randomUUID } from "node:crypto";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { createLabel } from "./labels";
import { listUserEmails } from "@polaris/auth";
import { isUuid } from "@/lib/uuid";
import { recordAudit } from "@/lib/audit-service";
import { requireMailManager } from "./org-mailboxes";
import { orgIdsWhere, type OrgActor } from "@/lib/orgs/org-service";
import { grantedCapability, grantedSubjects } from "@/lib/access/grants";
import {
    MailRuleError,
    RULE_COLUMNS,
    checkTargets,
    definitionOf,
    rowData,
    runOverInbox
} from "./rules";

/** One filter as the table shows it. */
export interface MailFilterView {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly definition: core.MailFilterDefinition;
    readonly position: number;
    readonly matchCount: number;
    readonly lastRunAt: string | null;
    /** Whose it is. */
    readonly owner: core.MailFilterOwner;
    /** Which mailboxes it applies to. On an organization's filter read by
     *  somebody who does not run its mail, only their own mailboxes are named. */
    readonly scope: core.MailFilterScope;
    /** Whether this reader may change it. */
    readonly editable: boolean;
}

/** An organization whose filters the table shows. */
export interface MailFilterOrg {
    readonly id: string;
    readonly name: string;
    /** Whether this reader runs its mail, and so may write its filters. */
    readonly manages: boolean;
    /** Its mailboxes, for the scope picker - only where `manages`. */
    readonly mailboxes: readonly { id: string; address: string; holder: string }[];
}

export interface MailFiltersPage {
    /** In the order they run: each organization's, then the reader's own. */
    readonly filters: MailFilterView[];
    readonly orgs: MailFilterOrg[];
    /** The reader has more filters of their own than the table shows. */
    readonly more?: boolean;
}

/** How many of the organizations' mailboxes a manager is offered to choose
 *  from at once; the picker says so when there are more. */
export const ORG_MAILBOX_CHOICES = 2000;

const VIEW_SELECT = {
    ...RULE_COLUMNS,
    accountId: true,
    ownerId: true,
    orgId: true,
    scope: true,
    position: true,
    matchCount: true,
    lastRunAt: true,
    mailboxes: { select: { accountId: true }, take: core.MAIL_FILTER_SCOPE_MAILBOXES }
} as const;

type ViewRow = {
    id: string;
    name: string;
    enabled: boolean;
    match: string;
    conditions: unknown;
    actions: unknown;
    stop: boolean;
    definition: unknown;
    accountId: string | null;
    ownerId: string | null;
    orgId: string | null;
    scope: string;
    position: number;
    matchCount: number;
    lastRunAt: Date | null;
    mailboxes: { accountId: string }[];
};

function scopeOf(row: ViewRow, visible?: ReadonlySet<string>): core.MailFilterScope {
    if (row.scope === "all") return { kind: "all" };
    const named = row.mailboxes.map((entry) => entry.accountId);
    // A filter saved before scopes, whose join row is missing: its one mailbox.
    if (named.length === 0 && row.accountId) named.push(row.accountId);
    return {
        kind: "selected",
        mailboxes: visible ? named.filter((id) => visible.has(id)) : named
    };
}

function toView(row: ViewRow, editable: boolean, visible?: ReadonlySet<string>): MailFilterView {
    return {
        id: row.id,
        name: row.name,
        enabled: row.enabled,
        definition: definitionOf(row),
        position: row.position,
        matchCount: row.matchCount,
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
        owner: row.orgId ? { kind: "org", orgId: row.orgId } : { kind: "me" },
        scope: scopeOf(row, visible),
        editable
    };
}

/** The organizations whose mail this person runs, as a member or owner. An
 *  instance administrator is not given every organization's filters on their
 *  own mail screen: they reach those by joining, like anybody else. */
async function managedOrgIds(actor: OrgActor): Promise<string[]> {
    return orgIdsWhere({ id: actor.id, isAdmin: false }, "mail.manage");
}

/**
 * Every filter this person sees: their own, and those of each organization
 * they hold a mailbox in or run the mail of. Bounded by the owner limit, so one
 * read per owner whatever the size of the mailboxes.
 */
export async function listMailFilters(actor: OrgActor): Promise<MailFiltersPage> {
    const [mine, held, managed] = await Promise.all([
        prisma.mailRule.findMany({
            where: { ownerId: actor.id, orgId: null },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: core.MAIL_FILTER_OWNER_LIMIT + 1,
            select: VIEW_SELECT
        }),
        prisma.mailAccount.findMany({
            where: { userId: actor.id, orgId: { not: null } },
            select: { id: true, orgId: true }
        }),
        managedOrgIds(actor)
    ]);
    const more = mine.length > core.MAIL_FILTER_OWNER_LIMIT;
    if (more) mine.length = core.MAIL_FILTER_OWNER_LIMIT;
    const heldIds = new Set(held.map((row) => row.id));
    const orgIds = [
        ...new Set([...managed, ...held.flatMap((row) => (row.orgId ? [row.orgId] : []))])
    ];
    if (orgIds.length === 0)
        return { filters: (mine as ViewRow[]).map((row) => toView(row, true)), orgs: [], more };

    const [orgRows, orgFilters, orgMailboxes] = await Promise.all([
        prisma.organization.findMany({
            where: { id: { in: orgIds } },
            select: { id: true, name: true },
            orderBy: { name: "asc" }
        }),
        prisma.mailRule.findMany({
            where: {
                OR: [
                    ...(managed.length > 0 ? [{ orgId: { in: managed } }] : []),
                    // Where they only hold a mailbox: the filters that apply to it.
                    {
                        orgId: { in: orgIds.filter((id) => !managed.includes(id)) },
                        OR: [
                            { scope: "all" },
                            { mailboxes: { some: { accountId: { in: [...heldIds] } } } }
                        ]
                    }
                ]
            },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: core.MAIL_FILTER_OWNER_LIMIT * orgIds.length,
            select: VIEW_SELECT
        }),
        managed.length > 0
            ? prisma.mailAccount.findMany({
                  where: { orgId: { in: managed } },
                  orderBy: [{ address: "asc" }],
                  take: ORG_MAILBOX_CHOICES,
                  select: {
                      id: true,
                      orgId: true,
                      address: true,
                      user: { select: { name: true, username: true } }
                  }
              })
            : Promise.resolve([])
    ]);

    const orgs: MailFilterOrg[] = orgRows.map((org) => ({
        id: org.id,
        name: org.name,
        manages: managed.includes(org.id),
        mailboxes: orgMailboxes
            .filter((row) => row.orgId === org.id)
            .map((row) => ({
                id: row.id,
                address: row.address,
                holder: row.user.name || `@${row.user.username ?? ""}`
            }))
    }));
    const order = new Map(orgs.map((org, index) => [org.id, index]));
    const fromOrgs = (orgFilters as ViewRow[])
        .filter((row) => row.orgId && order.has(row.orgId))
        .sort((a, b) => order.get(a.orgId!)! - order.get(b.orgId!)! || a.position - b.position)
        .map((row) => {
            const manages = managed.includes(row.orgId!);
            return toView(row, manages, manages ? undefined : heldIds);
        });
    return {
        filters: [...fromOrgs, ...(mine as ViewRow[]).map((row) => toView(row, true))],
        orgs,
        more
    };
}

/** A filter this person may change, with what it is scoped to. */
async function writable(actor: OrgActor, id: string) {
    const row = await prisma.mailRule.findUnique({ where: { id }, select: VIEW_SELECT });
    if (!row) throw new MailRuleError("That rule is not on this mailbox.");
    if (row.orgId) {
        await requireMailManager(actor, row.orgId);
        return row as ViewRow;
    }
    if (row.ownerId !== actor.id) throw new MailRuleError("That rule is not on this mailbox.");
    return row as ViewRow;
}

/** The mailboxes a scope reaches, checked to be the owner's: the person's own,
 *  or the organization's. Ids only, and every one named must be there. */
async function scopeMailboxes(
    actor: OrgActor,
    owner: core.MailFilterOwner,
    scope: core.MailFilterScope
): Promise<string[]> {
    const whose = owner.kind === "org" ? { orgId: owner.orgId } : { userId: actor.id };
    if (scope.kind === "all") {
        const rows = await prisma.mailAccount.findMany({ where: whose, select: { id: true } });
        return rows.map((row) => row.id);
    }
    const rows = await prisma.mailAccount.findMany({
        where: { id: { in: scope.mailboxes }, ...whose },
        select: { id: true }
    });
    if (rows.length !== scope.mailboxes.length)
        throw new MailRuleError("That mailbox is not yours.");
    return scope.mailboxes;
}

function ownerWhere(actor: OrgActor, owner: core.MailFilterOwner) {
    return owner.kind === "org" ? { orgId: owner.orgId } : { ownerId: actor.id, orgId: null };
}

async function requireRoom(
    actor: OrgActor,
    owner: core.MailFilterOwner,
    adding = 1
): Promise<void> {
    const count = await prisma.mailRule.count({ where: ownerWhere(actor, owner) });
    if (count + adding > core.MAIL_FILTER_OWNER_LIMIT)
        throw new MailRuleError("There are as many filters here as can be kept.");
}

/** What the scope columns of a row are written as. `accountId` is kept for a
 *  person's filter on exactly one mailbox, so an older Polaris still runs it. */
function scopeData(owner: core.MailFilterOwner, scope: core.MailFilterScope) {
    return {
        scope: scope.kind,
        accountId:
            owner.kind === "me" && scope.kind === "selected" && scope.mailboxes.length === 1
                ? scope.mailboxes[0]!
                : null
    };
}

/** How long a save waits on its run over the inbox before answering. */
const APPLY_WAIT_MS = 4000;

/** Run a filter over the inboxes it applies to, behind the caller; the number
 *  it caught if that finished within the wait, else null. */
async function applyOver(ruleId: string, mailboxes: readonly string[]): Promise<number | null> {
    const runs = mailboxes.map(
        (accountId) => runOverInbox(accountId, ruleId) ?? Promise.resolve(null)
    );
    if (runs.length === 0) return 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const counted = await Promise.race([
        Promise.all(runs).then((counts) =>
            counts.every((one) => typeof one === "number")
                ? counts.reduce<number>((sum, one) => sum + (one ?? 0), 0)
                : null
        ),
        new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), APPLY_WAIT_MS);
        })
    ]);
    clearTimeout(timer);
    return counted;
}

/**
 * Save a filter with its scope, new or in place. A filter keeps the owner it
 * was made with: an organization's stays the organization's.
 */
export async function saveMailFilter(
    actor: OrgActor,
    id: string | null,
    input: core.MailFilterSaveInput
): Promise<{ id: string; applied: number | null }> {
    const { filter, scope, owner } = input;
    if (owner.kind === "org") await requireMailManager(actor, owner.orgId);
    if (id) {
        const held = await writable(actor, id);
        const heldOwner = held.orgId ?? null;
        if ((owner.kind === "org" ? owner.orgId : null) !== heldOwner)
            throw new MailRuleError("That rule is not on this mailbox.");
    }
    const mailboxes = await scopeMailboxes(actor, owner, scope);
    if (owner.kind === "me") {
        // The folder a move files into is on the one mailbox the filter is on.
        await checkTargets(
            actor.id,
            scope.kind === "selected" ? scope.mailboxes[0]! : "",
            filter.definition
        );
    }
    const data = {
        ...rowData(filter.name, filter.enabled, filter.definition),
        ...scopeData(owner, scope)
    };
    const named = scope.kind === "selected" ? scope.mailboxes : [];

    let saved = id;
    if (id) {
        await prisma.$transaction([
            prisma.mailRuleMailbox.deleteMany({ where: { ruleId: id } }),
            prisma.mailRule.update({
                where: { id },
                data: { ...data, mailboxes: { create: named.map((accountId) => ({ accountId })) } }
            })
        ]);
    } else {
        await requireRoom(actor, owner);
        const last = await prisma.mailRule.findFirst({
            where: ownerWhere(actor, owner),
            orderBy: { position: "desc" },
            select: { position: true }
        });
        const created = await prisma.mailRule.create({
            data: {
                ...data,
                ...(owner.kind === "org" ? { orgId: owner.orgId } : { ownerId: actor.id }),
                position: (last?.position ?? -1) + 1,
                mailboxes: { create: named.map((accountId) => ({ accountId })) }
            },
            select: { id: true }
        });
        saved = created.id;
    }
    await recordAudit({
        actorId: actor.id,
        action: id ? "mail.filter.update" : "mail.filter.create",
        targetType: "mail-filter",
        targetId: saved!,
        // The switch and the reach only: the name and what it matches on can
        // quote somebody's correspondence.
        metadata: {
            enabled: filter.enabled,
            scope: scope.kind,
            mailboxes: mailboxes.length,
            ...(owner.kind === "org" ? { orgId: owner.orgId } : {})
        }
    });
    if (owner.kind === "org" || !filter.enabled || !filter.applyToExisting)
        return { id: saved!, applied: null };
    return { id: saved!, applied: await applyOver(saved!, mailboxes) };
}

/** Switch one on or off without opening it. */
export async function setMailFilterEnabled(
    actor: OrgActor,
    id: string,
    enabled: boolean
): Promise<void> {
    await writable(actor, id);
    await prisma.mailRule.update({ where: { id }, data: { enabled } });
    await recordAudit({
        actorId: actor.id,
        action: enabled ? "mail.filter.enable" : "mail.filter.disable",
        targetType: "mail-filter",
        targetId: id
    });
}

export async function deleteMailFilter(actor: OrgActor, id: string): Promise<void> {
    await writable(actor, id);
    await prisma.mailRule.delete({ where: { id } });
    // Whoever it was shared with loses the copy they had not taken yet.
    const { forgetSubject } = await import("@/lib/access/forget");
    await forgetSubject("mail.filter", [id]);
    await recordAudit({
        actorId: actor.id,
        action: "mail.filter.delete",
        targetType: "mail-filter",
        targetId: id
    });
}

/** A copy right below it, switched off, so it never runs twice over the same
 *  mail before it is changed. Same owner, same scope. */
export async function duplicateMailFilter(
    actor: OrgActor,
    id: string,
    name: string
): Promise<string> {
    const row = await writable(actor, id);
    const owner: core.MailFilterOwner = row.orgId
        ? { kind: "org", orgId: row.orgId }
        : { kind: "me" };
    await requireRoom(actor, owner);
    const scope = scopeOf(row);
    const named = scope.kind === "selected" ? scope.mailboxes : [];
    const copy = await prisma.$transaction(async (tx) => {
        await tx.mailRule.updateMany({
            where: { ...ownerWhere(actor, owner), position: { gt: row.position } },
            data: { position: { increment: 1 } }
        });
        return tx.mailRule.create({
            data: {
                ...rowData(name, false, definitionOf(row)),
                ...scopeData(owner, scope),
                ...(owner.kind === "org" ? { orgId: owner.orgId } : { ownerId: actor.id }),
                position: row.position + 1,
                mailboxes: { create: named.map((accountId) => ({ accountId })) }
            },
            select: { id: true }
        });
    });
    await recordAudit({
        actorId: actor.id,
        action: "mail.filter.create",
        targetType: "mail-filter",
        targetId: copy.id,
        metadata: { copyOf: id }
    });
    return copy.id;
}

/**
 * Put one owner's filters in this order. Ids that are not that owner's are
 * ignored; filters the list leaves out (one saved meanwhile) keep their
 * relative order after it, so nothing ever shares a place.
 */
export async function reorderMailFilters(
    actor: OrgActor,
    owner: core.MailFilterOwner,
    orderedIds: readonly string[]
): Promise<void> {
    if (owner.kind === "org") await requireMailManager(actor, owner.orgId);
    const current = await prisma.mailRule.findMany({
        where: ownerWhere(actor, owner),
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take: core.MAIL_FILTER_OWNER_LIMIT,
        select: { id: true, position: true }
    });
    const held = new Set(current.map((row) => row.id));
    const asked = [...new Set(orderedIds)].filter((id) => held.has(id));
    const rest = current.map((row) => row.id).filter((id) => !asked.includes(id));
    const next = [...asked, ...rest];
    const was = new Map(current.map((row) => [row.id, row.position]));
    const changed = next.flatMap((id, position) =>
        was.get(id) === position ? [] : [{ id, position }]
    );
    if (changed.length === 0) return;
    await prisma.$transaction(
        changed.map((one) =>
            prisma.mailRule.update({ where: { id: one.id }, data: { position: one.position } })
        )
    );
    await recordAudit({
        actorId: actor.id,
        action: "mail.filter.reorder",
        targetType: owner.kind === "org" ? "organization" : "user",
        targetId: owner.kind === "org" ? owner.orgId : actor.id
    });
}

/** Run a person's own filter over the mail already in the inboxes it applies
 *  to. Never an organization's: its managers cannot read that mail. */
export async function runMailFilterOverInbox(actor: OrgActor, id: string): Promise<void> {
    const row = await writable(actor, id);
    if (row.orgId) throw new MailRuleError("That rule is not on this mailbox.");
    const mailboxes = await scopeMailboxes(actor, { kind: "me" }, scopeOf(row));
    void applyOver(id, mailboxes);
}

/* -------------------------------------------------------------------------- */
/* Files                                                                       */
/* -------------------------------------------------------------------------- */

/** What a person's folders and labels are called, for a filter's steps to be
 *  written by name. Their own folders only: an organization's filter has none. */
async function namesFor(userId: string): Promise<core.MailFilterNames> {
    const [folders, labels] = await Promise.all([
        prisma.mailFolder.findMany({
            where: { account: { userId } },
            select: { id: true, name: true }
        }),
        prisma.mailLabel.findMany({ where: { userId }, select: { id: true, name: true } })
    ]);
    const folderNames = new Map(folders.map((row) => [row.id, row.name]));
    const labelNames = new Map(labels.map((row) => [row.id, row.name]));
    return { folderName: (id) => folderNames.get(id), labelName: (id) => labelNames.get(id) };
}

/** The chosen filters as a file, in the order they run. Only filters this
 *  person can see. */
export async function exportMailFilters(
    actor: OrgActor,
    ids: readonly string[]
): Promise<core.MailFilterFile> {
    const page = await listMailFilters(actor);
    const wanted = new Set(ids);
    const chosen = page.filters.filter((filter) => wanted.has(filter.id));
    if (chosen.length === 0) throw new MailRuleError("That rule is not on this mailbox.");
    const names = await namesFor(actor.id);
    return core.mailFilterFile(chosen.map((filter) => core.mailFilterToPortable(filter, names)));
}

/** What became of an import. */
export interface MailFilterImportResult {
    readonly created: number;
    /** Filters left out, by name, with the sentence why. */
    readonly skipped: readonly { name: string; reason: string }[];
}

/**
 * Add the filters of a file - or of an accepted share - to this person's own,
 * at the end of their list, each scoped as asked.
 *
 * Every folder and label name is resolved first, as confirmed: to one that is
 * theirs, to a new one made now, or left out. A folder belongs to a mailbox, so
 * folders are resolved only when the filters apply to exactly one; otherwise
 * their move steps are left out, as the preview said. A filter left with
 * nothing to do is skipped, and said.
 */
export async function importMailFilters(
    actor: OrgActor,
    input: core.MailFilterImportInput
): Promise<MailFilterImportResult> {
    const owner: core.MailFilterOwner = { kind: "me" };
    const mailboxes = await scopeMailboxes(actor, owner, input.scope);
    await requireRoom(actor, owner, input.file.filters.length);
    const single =
        input.scope.kind === "selected" && input.scope.mailboxes.length === 1
            ? input.scope.mailboxes[0]!
            : null;
    const needs = core.mailFilterPortableNeeds(input.file.filters);
    const key = core.mailFilterNameKey;

    const [labels, folders] = await Promise.all([
        prisma.mailLabel.findMany({
            where: { userId: actor.id },
            select: { id: true, name: true }
        }),
        single
            ? prisma.mailFolder.findMany({
                  where: { accountId: single },
                  select: { id: true, name: true, path: true }
              })
            : Promise.resolve([] as { id: string; name: string; path: string }[])
    ]);

    // A name to be made stands in as a placeholder id until the filters that
    // point at it are known to be kept, so nothing is made for one left out.
    const labelIds = new Map<string, string>();
    const newLabels = new Map<string, string>();
    for (const name of needs.labels) {
        const target = input.labels[key(name)] ?? { kind: "create" };
        if (target.kind === "skip") continue;
        if (target.kind === "existing") {
            if (!labels.some((row) => row.id === target.id))
                throw new MailRuleError("That label is not one of yours.");
            labelIds.set(key(name), target.id);
            continue;
        }
        const same = labels.find((row) => key(row.name) === key(name));
        if (same) {
            labelIds.set(key(name), same.id);
            continue;
        }
        const placeholder = randomUUID();
        labelIds.set(key(name), placeholder);
        newLabels.set(placeholder, name);
    }

    const folderIds = new Map<string, string>();
    const newFolders = new Map<string, string>();
    if (single) {
        for (const name of needs.folders) {
            const target = input.folders[key(name)] ?? { kind: "skip" };
            if (target.kind === "skip") continue;
            if (target.kind === "existing") {
                if (!folders.some((row) => row.id === target.id))
                    throw new MailRuleError("That folder is not in that mailbox.");
                folderIds.set(key(name), target.id);
                continue;
            }
            const same = folders.find(
                (row) => key(row.name) === key(name) || key(row.path) === key(name)
            );
            if (same) {
                folderIds.set(key(name), same.id);
                continue;
            }
            const placeholder = randomUUID();
            folderIds.set(key(name), placeholder);
            newFolders.set(placeholder, name);
        }
    }

    const skipped: { name: string; reason: string }[] = [];
    const kept: { portable: core.MailFilterPortable; definition: core.MailFilterDefinition }[] = [];
    for (const portable of input.file.filters) {
        const definition = core.mailFilterFromPortable(portable, {
            folder: (name) => folderIds.get(key(name)),
            label: (name) => labelIds.get(key(name))
        });
        const parsed = core.mailFilterDefinitionSchema.safeParse(definition);
        if (!parsed.success || !core.mailFilterDoesSomething(parsed.data.actions)) {
            skipped.push({ name: portable.name, reason: "Say what should happen" });
            continue;
        }
        // A file can carry a forward to anywhere: it is held to the same
        // addresses as a filter written here.
        const forwards = parsed.data.actions.filter((step) => step.kind === "forward");
        if (forwards.length > 0) {
            try {
                await checkTargets(actor.id, single ?? "", { ...parsed.data, actions: forwards });
            } catch (caught) {
                if (!(caught instanceof MailRuleError)) throw caught;
                skipped.push({ name: portable.name, reason: caught.message });
                continue;
            }
        }
        kept.push({ portable, definition: parsed.data });
    }

    const used = new Set(
        kept.flatMap(({ definition }) =>
            definition.actions.flatMap((step) =>
                step.kind === "label" ? [step.label] : step.kind === "move" ? [step.folder] : []
            )
        )
    );
    const made = new Map<string, string>();
    const madeLabels: string[] = [];
    for (const [placeholder, name] of newLabels) {
        if (!used.has(placeholder)) continue;
        const id = await createLabel(actor.id, name.trim(), "#6366f1");
        made.set(placeholder, id);
        madeLabels.push(id);
    }
    if (single && [...newFolders.keys()].some((placeholder) => used.has(placeholder))) {
        const { createFolderNamed } = await import("./messages");
        for (const [placeholder, name] of newFolders) {
            if (used.has(placeholder))
                made.set(placeholder, await createFolderNamed(actor.id, single, name));
        }
    }
    const resolved = kept.map(({ portable, definition }) => ({
        portable,
        definition: {
            ...definition,
            actions: definition.actions.map((step) =>
                step.kind === "label" && made.has(step.label)
                    ? { ...step, label: made.get(step.label)! }
                    : step.kind === "move" && made.has(step.folder)
                      ? { ...step, folder: made.get(step.folder)! }
                      : step
            )
        }
    }));

    const named = input.scope.kind === "selected" ? input.scope.mailboxes : [];
    const rows = await prisma
        .$transaction(
            async (tx) => {
                const last = await tx.mailRule.findFirst({
                    where: ownerWhere(actor, owner),
                    orderBy: { position: "desc" },
                    select: { position: true }
                });
                const start = (last?.position ?? -1) + 1;
                const out: { id: string }[] = [];
                for (const [index, { portable, definition }] of resolved.entries()) {
                    out.push(
                        await tx.mailRule.create({
                            data: {
                                ...rowData(portable.name, portable.enabled, definition),
                                ...scopeData(owner, input.scope),
                                ownerId: actor.id,
                                position: start + index,
                                mailboxes: { create: named.map((accountId) => ({ accountId })) }
                            },
                            select: { id: true }
                        })
                    );
                }
                return out;
            },
            // A full file is a hundred filters with their mailboxes: more than
            // the default five seconds on a busy database.
            { timeout: 60_000, maxWait: 10_000 }
        )
        .catch(async (caught: unknown) => {
            // Nothing was written, so the labels made for it go too. Folders
            // made on the mail server stay, and a retry finds them by name.
            if (madeLabels.length > 0)
                await prisma.mailLabel
                    .deleteMany({ where: { id: { in: madeLabels }, userId: actor.id } })
                    .catch(() => undefined);
            throw caught;
        });
    for (const row of rows) {
        await recordAudit({
            actorId: actor.id,
            action: "mail.filter.create",
            targetType: "mail-filter",
            targetId: row.id,
            metadata: { imported: true, scope: input.scope.kind, mailboxes: mailboxes.length }
        });
    }
    return { created: rows.length, skipped };
}

/* -------------------------------------------------------------------------- */
/* Shared copies                                                               */
/* -------------------------------------------------------------------------- */

/** How many filters shared with somebody the table lists. */
const SHARED_LIMIT = 100;

/** The addresses a copy of this person's filter must never quote: their
 *  mailboxes and the addresses on their account. */
async function privateAddresses(userId: string): Promise<string[]> {
    const [mailboxes, emails] = await Promise.all([
        prisma.mailAccount.findMany({ where: { userId }, select: { address: true } }),
        listUserEmails(userId)
    ]);
    return [...mailboxes.map((row) => row.address), ...emails.map((entry) => entry.email)];
}

type ShareRow = Parameters<typeof definitionOf>[0] & { name: string; enabled: boolean };

/** What a copy of one person's filter is built against: their names and the
 *  addresses it must never quote. */
async function shareContext(
    ownerId: string
): Promise<{ names: core.MailFilterNames; addresses: string[] }> {
    const [names, addresses] = await Promise.all([namesFor(ownerId), privateAddresses(ownerId)]);
    return { names, addresses };
}

/** The copy of one person's filter that a share hands over, or null. */
async function shareCopy(
    ownerId: string,
    row: ShareRow,
    context?: { names: core.MailFilterNames; addresses: string[] }
) {
    const { names, addresses } = context ?? (await shareContext(ownerId));
    return core.mailFilterShareCopy(
        { name: row.name, enabled: row.enabled, definition: definitionOf(row) },
        names,
        addresses
    );
}

/** Whether a filter can be shared by this person: theirs, and still something
 *  once what is private to them is taken out. */
export async function filterShareState(
    userId: string,
    id: string
): Promise<"missing" | "empty" | "ok"> {
    if (!isUuid(id)) return "missing";
    const row = await prisma.mailRule.findFirst({
        where: { id, ownerId: userId, orgId: null },
        select: RULE_COLUMNS
    });
    if (!row) return "missing";
    return (await shareCopy(userId, row)) ? "ok" : "empty";
}

/** A filter somebody shared with this person, as the copy they would get. */
export interface SharedMailFilter {
    readonly id: string;
    readonly from: string;
    readonly filter: core.MailFilterPortable;
}

export async function listSharedMailFilters(userId: string): Promise<SharedMailFilter[]> {
    const held = await grantedSubjects(userId, "mail.filter");
    const ids = [...held.keys()].filter(isUuid).slice(0, SHARED_LIMIT);
    if (ids.length === 0) return [];
    const rows = await prisma.mailRule.findMany({
        where: { id: { in: ids }, ownerId: { not: null }, orgId: null },
        orderBy: { createdAt: "desc" },
        select: {
            ...RULE_COLUMNS,
            ownerId: true,
            owner: { select: { name: true, username: true } }
        }
    });
    const owners = [
        ...new Set(
            rows.flatMap((row) => (row.ownerId && row.ownerId !== userId ? [row.ownerId] : []))
        )
    ];
    const contexts = new Map(
        await Promise.all(
            owners.map(async (ownerId) => [ownerId, await shareContext(ownerId)] as const)
        )
    );
    const out: SharedMailFilter[] = [];
    for (const row of rows) {
        const context = row.ownerId ? contexts.get(row.ownerId) : undefined;
        if (!row.ownerId || !context) continue;
        const filter = await shareCopy(row.ownerId, row, context);
        if (!filter) continue;
        out.push({ id: row.id, from: row.owner?.name || `@${row.owner?.username ?? ""}`, filter });
    }
    return out;
}

/**
 * Take a copy of a filter shared with this person into their own filters. The
 * copy is built here from the sender's filter as it is now - never from what
 * the screen sends - and goes through the same import as a file.
 */
export async function acceptSharedMailFilter(
    actor: OrgActor,
    id: string,
    choice: Omit<core.MailFilterImportInput, "file">
): Promise<MailFilterImportResult> {
    const capability = await grantedCapability(actor.id, "mail.filter", id);
    if (!core.atLeast("mail.filter", capability, "view"))
        throw new MailRuleError("That rule is not on this mailbox.");
    const row = await prisma.mailRule.findFirst({
        where: { id, ownerId: { not: null }, orgId: null },
        select: { ...RULE_COLUMNS, ownerId: true }
    });
    if (!row?.ownerId) throw new MailRuleError("That rule is not on this mailbox.");
    const filter = await shareCopy(row.ownerId, row);
    if (!filter) throw new MailRuleError("That rule is not on this mailbox.");
    const result = await importMailFilters(actor, {
        ...choice,
        file: core.mailFilterFile([filter])
    });
    // Taken: it leaves "Shared with you", so it cannot be added twice.
    if (result.created > 0) await letGoOfShare(actor.id, id);
    await recordAudit({
        actorId: actor.id,
        action: "mail.filter.accept",
        targetType: "mail-filter",
        targetId: id
    });
    return result;
}

/** Drop what this person was handed of a shared filter. The sender's filter
 *  and anybody else's share of it stay. */
async function letGoOfShare(userId: string, id: string): Promise<void> {
    await prisma.accessGrant.deleteMany({
        where: {
            subjectType: "mail.filter",
            subjectId: id,
            principalType: "user",
            principalId: userId
        }
    });
}

/** Turn down a filter shared with this person: it leaves their list. */
export async function dismissSharedMailFilter(actor: OrgActor, id: string): Promise<void> {
    if (!isUuid(id)) return;
    await letGoOfShare(actor.id, id);
    await recordAudit({
        actorId: actor.id,
        action: "mail.filter.dismiss",
        targetType: "mail-filter",
        targetId: id
    });
}
