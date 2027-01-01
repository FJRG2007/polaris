"use server";

/**
 * Every write the Tasks app makes.
 *
 * Each action does the same three things in the same order: check the instance
 * permission, check the space role, then validate the payload against the shared
 * schema before anything reaches a service. The client's copy of that schema is
 * what makes the form show errors as you type; this one is what makes them true.
 *
 * Actions return `{ error }` rather than throwing, because a rejected server
 * action inside a transition escalates to the nearest error boundary and would
 * replace the whole screen over one refused write (see run-action).
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import * as access from "@/lib/tasks/access";
import * as orgs from "@/lib/orgs/org-service";
import * as docs from "@/lib/tasks/doc-service";
import * as time from "@/lib/tasks/time-service";
import { recordAudit } from "@/lib/audit-service";
import { schemaMessage } from "./schema-message";
import { refusalText } from "@/lib/tasks/refusal";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import { prisma } from "@polaris/db";
import { isUuid } from "@/lib/uuid";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import { requirePermission, requireUser, sessionCan } from "@/lib/session";
import { agentOptionsFor, type AgentOption } from "@/lib/agents/agent-readiness";
import { codeSourcesFor, type CodeSource } from "@/lib/polar/agents/code-sources";
import { resolvedStart } from "@/lib/polar/agents/resolve-start";
import * as repoOptions from "@/lib/agents/repo-options";
import { startSessionAction } from "@/components/agents/sessions/actions";
import * as tasks from "@/lib/tasks/task-service";
import * as views from "@/lib/tasks/view-service";
import * as forms from "@/lib/tasks/form-service";
import * as spaces from "@/lib/tasks/space-service";
import * as shares from "@/lib/tasks/share-service";
import * as connectors from "@/lib/tasks/share-connectors";
import { publishTaskChange } from "@/lib/tasks/live";
import * as commits from "@/lib/tasks/commit-service";
import { finishModeSchema } from "@/lib/polar/finish";
import * as files from "@/lib/tasks/attachment-service";
import * as planning from "@/lib/tasks/planning-service";
import * as details from "@/lib/tasks/task-detail-service";
import * as polarComment from "@/lib/tasks/polar-comment";
import * as automations from "@/lib/tasks/automation-service";

const TASKS_PATH = "/tasks";

type TaskErrorKey = Extract<NamespaceKey<"tasks">, `errors.${string}`>;

/** The caller, once the instance permission has been established. */
async function actor(
    permission: "tasks.read" | "tasks.manage" = "tasks.manage"
): Promise<access.TaskActor> {
    const user = await requirePermission(permission);
    return { id: user.id, isAdmin: user.isAdmin };
}

/** Turn whatever went wrong into one line the user can act on. Service errors
 *  are written for people and pass through; anything else is a bug and is
 *  logged rather than shown. */
async function failure(caught: unknown, fallback: TaskErrorKey): Promise<{ error: string }> {
    const t = await getTranslations("tasks");
    const refused = refusalText(t, caught);
    if (refused) return { error: refused };
    if (caught instanceof Error && caught.message && !caught.message.includes("\n"))
        return { error: caught.message };
    console.error(caught);
    return { error: t(fallback) };
}

/** A reply in the reader's language. */
async function errorText(key: TaskErrorKey): Promise<string> {
    return (await getTranslations("tasks"))(key);
}

/** The first thing a schema refused, in the reader's language, or `fallback`
 *  when it said nothing. */
async function inputError(message: string | undefined, fallback: TaskErrorKey): Promise<string> {
    const t = await getTranslations("tasks");
    return schemaMessage(t, message, t(fallback));
}

/**
 * Tell the team's tabs that a space moved. They are holding /api/tasks/stream
 * open, so a task assigned in one browser lands in the assignee's without them
 * reloading.
 *
 * `where` names the space or spaces the write touched, and it is what keeps a
 * change in one team's space from re-rendering another team's screen. A write
 * with no space is a write nothing else can see - a goal or a page somebody
 * keeps to themselves, a timer that was not running - so it announces nothing
 * rather than waking the whole instance to look at something private.
 *
 * The person who made the change is not among them: the stream drops a signal
 * for its own actor, because their tab either revalidated with the call or drew
 * the result before it went out.
 */
function announce(
    caller: access.TaskActor,
    where?: string | readonly (string | null)[] | null
): void {
    const named = typeof where === "string" ? [where] : (where ?? []);
    for (const spaceId of new Set(named.filter((id): id is string => Boolean(id)))) {
        publishTaskChange({ spaceId, actorId: caller.id });
    }
}

/**
 * Refresh the screens a change can be visible on, for the person who made it and
 * for everyone else looking at the same work.
 *
 * Revalidating the subtree beats trying to guess which page the user is on, and
 * the app is small enough for that to be cheap.
 *
 * Not for a write made from inside something half filled in. Revalidating a
 * layout re-suspends the boundary these screens are drawn under, and everything
 * below it is torn down and built again - so an open dialog comes back empty,
 * taking whatever had been typed into it. A write like that announces itself and
 * leaves the screen alone; `createTagAction` is the one that happens mid-form.
 */
function refresh(
    caller: access.TaskActor,
    where?: string | readonly (string | null)[] | null
): void {
    revalidatePath(TASKS_PATH, "layout");
    announce(caller, where);
}

// ---------------------------------------------------------------------------
// Spaces, folders, lists
// ---------------------------------------------------------------------------

/**
 * The first space, made in one press.
 *
 * A brand-new account arrived at Tasks with nothing at all - no space, no
 * folder, no list - and was told to add a task, which it had nowhere to put. The
 * hierarchy is three words long and completely obvious once you have seen one of
 * each, and completely opaque before that; making somebody build it from an
 * empty screen to find out what the product does is a tax charged at exactly the
 * wrong moment. Every tool this resembles opens with a space already there.
 *
 * Made on the first press rather than at sign-up, and that is deliberate: an
 * account that never opens Tasks should not have a space sitting in the database
 * for ever, and a press costs the same as a page load did.
 *
 * Refuses to make a second one. Two presses on a slow connection, or two tabs,
 * would otherwise leave somebody with two identical spaces to tidy up on their
 * first minute in the product - so an account that already has a space of its
 * own is handed that one back instead.
 */
export async function startTasksAction(): Promise<{
    spaceId?: string;
    listId?: string;
    error?: string;
}> {
    const caller = await actor();

    const existing = await prisma.taskSpace.findFirst({
        where: { ownerId: caller.id, archived: false, orgId: null },
        orderBy: { createdAt: "asc" },
        select: { id: true, lists: { where: { archived: false }, select: { id: true }, take: 1 } }
    });
    if (existing) {
        return { spaceId: existing.id, listId: existing.lists[0]?.id };
    }

    // Named for what it is rather than after the person: "My work" reads the
    // same on the day it is made and on the day somebody else is invited into
    // it, and it is one rename away from whatever they actually want.
    const space = await createSpaceAction({ name: "My work" });
    if (space.error || !space.id)
        return { error: space.error ?? (await errorText("errors.setUpFirstSpace")) };

    const list = await createListAction({ spaceId: space.id, name: "To do" });
    // A space with no list is still a space somebody can work in, so a list that
    // would not be made is not worth failing the whole thing over.
    return { spaceId: space.id, listId: list.id };
}

export async function createSpaceAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.spaceSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkDetails") };
    try {
        // Creating work on an organization's behalf takes being allowed to run
        // its work, so somebody who merely belongs to it cannot put a space
        // nobody asked for on the group's shelf.
        if (parsed.data.orgId)
            await orgs.requireOrgPermission(caller, parsed.data.orgId, "spaces.manage");
        const created = await spaces.createSpace(caller.id, parsed.data);
        // Stamped with the organization when it has one, so the group's own
        // history records the work being made rather than only the maker's.
        await recordAudit({
            actorId: caller.id,
            orgId: parsed.data.orgId ?? undefined,
            action: "tasks.space.create",
            targetType: "space",
            targetId: created.id
        });
        refresh(caller, created.id);
        return { id: created.id };
    } catch (caught) {
        return failure(caught, "errors.createSpace");
    }
}

export async function updateSpaceAction(
    spaceId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.spaceSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkDetails") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.updateSpace(spaceId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveSpace");
    }
}

export async function deleteSpaceAction(spaceId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const role = await access.requireSpace(caller, spaceId, "admin");
        if (role !== "owner") return { error: await errorText("errors.ownerDeletes") };
        await spaces.deleteSpace(spaceId);
        await recordAudit({
            actorId: caller.id,
            action: "tasks.space.delete",
            targetType: "space",
            targetId: spaceId
        });
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteSpace");
    }
}

/**
 * What the access dialog says around the share dialog for one space or folder:
 * its current name, the path to it and - for a folder - the grants made further up that already reach it.
 *
 * Who it is handed to is read and written by the share dialog itself
 * (`app/(app)/access-actions.ts`, subject `task.space` / `task.folder`), which
 * is the one place Tasks keeps that. Reading this is `guest`: seeing who else is
 * here is part of being here.
 */
export async function accessDetailAction(
    kind: "space" | "folder",
    id: string
): Promise<{
    name?: string;
    path?: string;
    inherited?: spaces.InheritedGrantView[];
    error?: string;
}> {
    const caller = await actor("tasks.read");
    try {
        if (kind === "space") {
            await access.requireSpace(caller, String(id), "guest");
            const space = await spaces.getSpace(String(id));
            if (!space) return { error: await errorText("errors.spaceGone") };
            return {
                name: space.name,
                path: "",
                inherited: []
            };
        }
        const { spaceId } = await access.requireFolder(caller, String(id), "guest");
        const [folder, space] = await Promise.all([
            spaces.getFolder(String(id)),
            spaces.getSpace(spaceId)
        ]);
        if (!folder) return { error: await errorText("errors.folderGone") };
        const inherited = await spaces.inheritedFolderGrants(folder, space?.name ?? "");
        return {
            name: folder.name,
            path: folder.path.map((entry) => entry.name).join(" / "),
            inherited
        };
    } catch (caught) {
        return failure(caught, "errors.readAccess");
    }
}

export async function createFolderAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.folderSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterName") };
    try {
        // A subfolder is authorized against the folder it goes into, so somebody
        // invited to one client can organize inside it without holding the space.
        if (parsed.data.parentId)
            await access.requireFolder(caller, parsed.data.parentId, "member");
        else await access.requireSpace(caller, parsed.data.spaceId, "member");
        const id = await spaces.createFolder(parsed.data);
        refresh(caller, parsed.data.spaceId);
        return { id };
    } catch (caught) {
        return failure(caught, "errors.createFolder");
    }
}

export async function renameFolderAction(
    folderId: string,
    name: string
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.containerName.safeParse(name);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterName") };
    try {
        const { spaceId } = await access.requireFolder(caller, folderId, "member");
        await spaces.renameFolder(folderId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.renameFolder");
    }
}

export async function deleteFolderAction(folderId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireFolder(caller, folderId, "admin");
        await spaces.deleteFolder(folderId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteFolder");
    }
}

/** Reparent or reposition a folder after a drag in the sidebar. */
export async function moveFolderAction(
    folderId: string,
    move: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.containerMoveSchema.safeParse(move);
    if (!parsed.success) return { error: await errorText("errors.dropPlace") };
    try {
        const { spaceId } = await access.requireFolder(caller, folderId, "member");
        // Both ends are checked: dragging out of a branch you may edit into one
        // you may not is still a write to the destination.
        if (parsed.data.parentId)
            await access.requireFolder(caller, parsed.data.parentId, "member");
        else await access.requireSpace(caller, spaceId, "member");
        await spaces.moveFolder(spaceId, folderId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.moveFolder");
    }
}

/** Move a list into a folder, out to the space root, or up and down its
 *  siblings, after a drag in the sidebar. */
export async function moveListAction(listId: string, move: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.containerMoveSchema.safeParse(move);
    if (!parsed.success) return { error: await errorText("errors.dropPlace") };
    try {
        const { spaceId } = await access.requireList(caller, listId, "member");
        if (parsed.data.parentId)
            await access.requireFolder(caller, parsed.data.parentId, "member");
        else await access.requireSpace(caller, spaceId, "member");
        await spaces.moveList(spaceId, listId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.moveList");
    }
}

/** Who a new space could belong to besides the person making it. Fetched when
 *  the create form opens rather than sent with every page, because most people
 *  are in no organization at all and the form then asks nothing extra. */
export async function spaceOwnerOptionsAction(): Promise<{
    orgs?: { id: string; name: string }[];
    /** Whoever is asking, so the picker can draw them the way every other list
     *  of people in Polaris draws somebody: their face and their name, not the
     *  words "your own space". */
    me?: { id: string; name: string };
    /** The shelf that is open. What the picker starts on: somebody working from
     *  a client's shelf who presses "new space" means a space for that client,
     *  and defaulting to their own is how a company's work ends up on somebody's
     *  personal shelf where nobody else can find it. */
    scopeOrgId?: string | null;
    error?: string;
}> {
    const caller = await actor();
    try {
        const [list, scopeOrgId] = await Promise.all([
            orgs.listAdministeredOrgs(caller),
            scopeOrgIdFor(caller.id)
        ]);
        const user = await requireUser();
        return {
            orgs: list,
            me: { id: user.id, name: user.name },
            // Only when it is one they may actually create for; a shelf they
            // merely belong to is not an answer the picker can start on.
            scopeOrgId: list.some((org) => org.id === scopeOrgId) ? scopeOrgId : null
        };
    } catch (caught) {
        return failure(caught, "errors.readOrganizations");
    }
}

/** What the sidebar needs to open a create dialog for a space or one folder in
 *  it: the vocabulary of that space and the lists a task could go into. Fetched
 *  when the dialog opens rather than sent with every page, because most visits
 *  never create anything. */
export async function createContextAction(
    spaceId: string,
    folderId: string | null
): Promise<{ context?: spaces.CreateContext; error?: string }> {
    const caller = await actor();
    try {
        // A folder is cleared on its own, so the space read below has to be the
        // folder's: a space named beside somebody's folder is not one they reach.
        if (folderId) {
            const folder = await access.requireFolder(caller, folderId, "member");
            if (folder.spaceId !== spaceId) throw new access.TaskAccessError();
        } else await access.requireSpace(caller, spaceId, "member");
        const [statuses, tags, people, lists] = await Promise.all([
            spaces.listStatuses(spaceId),
            spaces.listTags(spaceId),
            spaces.spacePeople(spaceId),
            spaces.branchLists(spaceId, folderId)
        ]);
        return { context: { spaceId, statuses, tags, people, lists } };
    } catch (caught) {
        return failure(caught, "errors.openThat");
    }
}

export async function createListAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.listSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkDetails") };
    try {
        // Authorized against the folder it goes into when there is one, so
        // somebody invited to a single project can add a list inside it without
        // being handed the space around it.
        if (parsed.data.folderId)
            await access.requireFolder(caller, parsed.data.folderId, "member");
        else await access.requireSpace(caller, parsed.data.spaceId, "member");
        const id = await spaces.createList(parsed.data);
        refresh(caller, parsed.data.spaceId);
        return { id };
    } catch (caught) {
        return failure(caught, "errors.createList");
    }
}

/**
 * The list a task created on a space or a folder goes into, made if that
 * container holds none. Authorized exactly as creating a list is, because when
 * there is nothing there yet that is what this does.
 */
export async function ensureListAction(
    spaceId: unknown,
    folderId: unknown
): Promise<{ list?: { id: string; name: string }; error?: string }> {
    const caller = await actor();
    const parsed = core.listSchema.safeParse({ spaceId, folderId, name: core.DEFAULT_LIST_NAME });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkDetails") };
    try {
        if (parsed.data.folderId)
            await access.requireFolder(caller, parsed.data.folderId, "member");
        else await access.requireSpace(caller, parsed.data.spaceId, "member");
        const list = await spaces.ensureList(parsed.data);
        refresh(caller, parsed.data.spaceId);
        return { list };
    } catch (caught) {
        return failure(caught, "errors.makeList");
    }
}

export async function updateListAction(
    listId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireList(caller, listId, "member");
        const parsed = core.listSchema.safeParse({ ...(input as object), spaceId });
        if (!parsed.success)
            return {
                error: await inputError(parsed.error.issues[0]?.message, "errors.checkDetails")
            };
        await spaces.updateList(listId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveList");
    }
}

/** Rename in place from the sidebar. Separate from updateListAction because that
 *  one takes the whole list and would blank the fields a rename never sees. */
export async function renameListAction(listId: string, name: string): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.containerName.safeParse(name);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterName") };
    try {
        const { spaceId } = await access.requireList(caller, listId, "member");
        await spaces.renameList(listId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.renameList");
    }
}

export async function renameSpaceAction(
    spaceId: string,
    name: string
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.containerName.safeParse(name);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterName") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.renameSpace(spaceId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.renameSpace");
    }
}

export async function deleteListAction(listId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireList(caller, listId, "admin");
        await spaces.deleteList(listId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteList");
    }
}

// ---------------------------------------------------------------------------
// Statuses, tags, custom fields
// ---------------------------------------------------------------------------

export async function createStatusAction(
    spaceId: string,
    input: { name: string; type: core.TaskStatusType; color: string }
): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.statusSchema.safeParse({ spaceId, ...input });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkStatus") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        const id = await spaces.createStatus(
            spaceId,
            parsed.data.name,
            parsed.data.type,
            parsed.data.color
        );
        refresh(caller, spaceId);
        return { id };
    } catch (caught) {
        return failure(caught, "errors.addStatus");
    }
}

export async function updateStatusAction(
    spaceId: string,
    statusId: string,
    input: { name: string; type: core.TaskStatusType; color: string }
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.statusSchema.safeParse({ spaceId, ...input });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkStatus") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.updateStatus(spaceId, statusId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveStatus");
    }
}

export async function deleteStatusAction(
    spaceId: string,
    statusId: string,
    fate: spaces.ColumnWorkFate
): Promise<{ error?: string }> {
    const caller = await actor();
    if (fate.kind !== "move" && fate.kind !== "archive" && fate.kind !== "delete") {
        return { error: await errorText("errors.sayWhatToDo") };
    }
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.deleteStatus(spaceId, statusId, fate);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeStatus");
    }
}

export async function reorderStatusesAction(
    spaceId: string,
    orderedIds: string[]
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.reorderStatuses(spaceId, orderedIds);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.reorderStatuses");
    }
}

export async function createTagAction(
    spaceId: string,
    name: string,
    color: string
): Promise<{ tag?: spaces.TagView; error?: string }> {
    const caller = await actor();
    const parsed = core.tagSchema.safeParse({ spaceId, name, color });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkTag") };
    try {
        await access.requireSpace(caller, spaceId, "member");
        const tag = await spaces.createTag(spaceId, parsed.data.name, parsed.data.color);
        // Announced rather than revalidated. Most tags are born in a picker
        // inside a task somebody is still writing, and re-rendering the screen
        // under them takes the task with it. The picker has already drawn the
        // tag; the space's settings screen, where the other few are made, asks
        // for the new list itself.
        announce(caller, spaceId);
        return { tag };
    } catch (caught) {
        return failure(caught, "errors.addTag");
    }
}

export async function updateTagAction(
    spaceId: string,
    tagId: string,
    name: string,
    color: string
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.tagSchema.safeParse({ spaceId, name, color });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkTag") };
    try {
        await access.requireSpace(caller, spaceId, "member");
        await spaces.updateTag(spaceId, tagId, parsed.data.name, parsed.data.color);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveTag");
    }
}

export async function deleteTagAction(spaceId: string, tagId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.deleteTag(spaceId, tagId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeTag");
    }
}

export async function createCustomFieldAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.customFieldSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkField") };
    try {
        await access.requireSpace(caller, parsed.data.spaceId, "admin");
        await spaces.createCustomField(parsed.data);
        refresh(caller, parsed.data.spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.addField");
    }
}

export async function updateCustomFieldAction(
    spaceId: string,
    fieldId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.customFieldSchema.safeParse({ ...(input as object), spaceId });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkField") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.updateCustomField(spaceId, fieldId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveField");
    }
}

export async function deleteCustomFieldAction(
    spaceId: string,
    fieldId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await spaces.deleteCustomField(spaceId, fieldId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeField");
    }
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export async function createTaskAction(
    input: unknown
): Promise<{ id?: string; reference?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.taskCreateSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkTask") };
    try {
        const { spaceId } = await access.requireList(caller, parsed.data.listId, "member");
        // A subtask hangs under a task the caller can reach, in the same space:
        // an id typed in from elsewhere would otherwise tie this work to a task
        // in a space they have nothing to do with.
        if (parsed.data.parentId) {
            const parent = await access.requireTask(caller, parsed.data.parentId, "member");
            if (parent.spaceId !== spaceId) throw new access.TaskAccessError();
        }
        const created = await tasks.createTask(caller.id, spaceId, parsed.data);
        refresh(caller, spaceId);
        return created;
    } catch (caught) {
        return failure(caught, "errors.createTask");
    }
}

export async function updateTaskAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.taskUpdateSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkTask") };
    try {
        const { spaceId } = await access.requireTask(caller, parsed.data.taskId, "member");
        await tasks.updateTask(caller.id, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveTask");
    }
}

export async function moveTaskAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.taskMoveSchema.safeParse(input);
    if (!parsed.success) return { error: await errorText("errors.dropPlace") };
    try {
        const { spaceId } = await access.requireTask(caller, parsed.data.taskId, "member");
        await tasks.moveTask(caller.id, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.moveTask");
    }
}

/** Keep the order a screen was showing, because somebody just dragged a task
 *  into it. Ordering work is changing it, so it takes the same membership as
 *  every other task write, and an id the caller may not write drops out of the
 *  arrangement rather than failing the drag. */
export async function arrangeTasksAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.taskArrangeSchema.safeParse(input);
    if (!parsed.success) return { error: await errorText("errors.dropOrder") };
    try {
        const cleared = await access.writableTasks(caller, parsed.data.taskIds, "member");
        const writable = new Set(cleared.map((task) => task.id));
        await tasks.arrangeTasks(parsed.data.taskIds.filter((id) => writable.has(id)));
        refresh(
            caller,
            cleared.map((task) => task.spaceId)
        );
        return {};
    } catch (caught) {
        return failure(caught, "errors.keepOrder");
    }
}

export async function bulkUpdateAction(
    input: unknown
): Promise<{ count?: number; error?: string }> {
    const caller = await actor();
    const parsed = core.taskBulkSchema.safeParse(input);
    if (!parsed.success) return { error: await errorText("errors.checkSelection") };
    try {
        const writable = await access.writableTasks(caller, parsed.data.taskIds, "member");
        // Moving a selection into a list is a write on that list too, and the
        // destination arrives from the browser like the rest of it.
        if (parsed.data.listId) await access.requireList(caller, parsed.data.listId, "member");
        const count = await tasks.bulkUpdate(caller.id, writable, parsed.data);
        refresh(
            caller,
            writable.map((task) => task.spaceId)
        );
        return { count };
    } catch (caught) {
        return failure(caught, "errors.applyChange");
    }
}

/**
 * Paste a selection into a list.
 *
 * Two permissions, not one: whoever pastes has to be able to read every task
 * they copied and to write to the list they are putting it in. The read is the
 * narrowing every other selection goes through - an id that moved out of reach
 * since the screen loaded is left out rather than failing the paste - and the
 * write on the destination is checked outright, because that one is a single
 * place somebody either may or may not put work.
 */
export async function copyTasksAction(
    input: unknown
): Promise<{ report?: tasks.TaskCopyReport; error?: string }> {
    const caller = await actor();
    const parsed = core.taskCopySchema.safeParse(input);
    if (!parsed.success) return { error: await errorText("errors.checkSelection") };
    try {
        const destination = await access.requireList(caller, parsed.data.listId, "member");
        const readable = await access.writableTasks(caller, parsed.data.taskIds, "guest");
        if (readable.length === 0) return { error: await errorText("errors.noneToCopy") };
        const report = await tasks.copyTasks(
            caller.id,
            readable.map((task) => task.id),
            parsed.data.listId
        );
        refresh(caller, destination.spaceId);
        return { report };
    } catch (caught) {
        return failure(caught, "errors.pasteTasks");
    }
}

/** Delete a selection. The ids arrive from the browser like any other list, so
 *  what is actually deleted is the part of it the caller was cleared to write -
 *  the same narrowing a bulk edit goes through. */
export async function deleteTasksAction(
    input: unknown
): Promise<{ count?: number; error?: string }> {
    const caller = await actor();
    const parsed = core.taskSelectionSchema.safeParse(input);
    if (!parsed.success) return { error: await errorText("errors.checkSelection") };
    try {
        const writable = await access.writableTasks(caller, parsed.data.taskIds, "member");
        const count = await tasks.deleteTasks(writable.map((task) => task.id));
        refresh(
            caller,
            writable.map((task) => task.spaceId)
        );
        return { count };
    } catch (caught) {
        return failure(caught, "errors.deleteTasks");
    }
}

export async function deleteTaskAction(taskId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await tasks.deleteTask(taskId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteTask");
    }
}

export async function duplicateTaskAction(
    taskId: string
): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        const id = await tasks.duplicateTask(caller.id, taskId);
        refresh(caller, spaceId);
        return { id: id ?? undefined };
    } catch (caught) {
        return failure(caught, "errors.duplicateTask");
    }
}

/** Everything the task panel needs, so opening a card is one round trip. */
export async function getTaskDetailAction(taskId: string): Promise<{
    detail?: tasks.TaskDetail;
    error?: string;
}> {
    const caller = await actor("tasks.read");
    try {
        await access.requireTask(caller, taskId, "guest");
        const detail = await tasks.getTaskDetail(taskId);
        return detail ? { detail } : { error: await errorText("errors.taskGone") };
    } catch (caught) {
        return failure(caught, "errors.openTask");
    }
}

export async function setWatchingAction(
    taskId: string,
    watching: boolean
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    try {
        await access.requireTask(caller, taskId, "guest");
        await details.setWatching(taskId, caller.id, watching);
        return {};
    } catch (caught) {
        return failure(caught, "errors.changeThat");
    }
}

// ---------------------------------------------------------------------------
// Comments, checklists, dependencies, fields
// ---------------------------------------------------------------------------

export async function addCommentAction(
    input: unknown
): Promise<{ commentId?: string; error?: string }> {
    const caller = await actor("tasks.read");
    const parsed = core.commentSchema.safeParse(input);
    if (!parsed.success)
        return {
            error: await inputError(parsed.error.issues[0]?.message, "errors.writeSomething")
        };
    try {
        const { spaceId } = await access.requireTask(caller, parsed.data.taskId, "guest");
        // The id comes back so files sent with the comment can be attached to it.
        // They upload after it exists rather than before: a file belonging to a
        // comment that was refused is a file on the task nobody meant to add.
        const commentId = await details.addComment(caller.id, parsed.data);
        refresh(caller, spaceId);
        return { commentId };
    } catch (caught) {
        return failure(caught, "errors.postComment");
    }
}

const polarPressSchema = z.object({
    taskId: z.string().uuid(),
    commentId: z.string().uuid(),
    action: z.enum(["polar.retry", "polar.approve", "polar.cancel"]),
    value: z.string().trim().min(1).max(200).nullable()
});

/**
 * A button under Polar's comment: Try again, or Approve/Cancel for a change it
 * offered. Only the person who asked may press it, and an approved change runs
 * with their permissions, checked again now. Anything but a refusal written for
 * people is logged and answered with one readable line.
 */
export async function pressPolarCommentAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    const parsed = polarPressSchema.safeParse(input);
    if (!parsed.success) return { error: await errorText("errors.polarPress") };
    try {
        await access.requireTask(caller, parsed.data.taskId, "guest");
        await polarComment.pressTaskPolar(caller, parsed.data);
        revalidatePath(TASKS_PATH, "layout");
        return {};
    } catch (caught) {
        const refused = refusalText(await getTranslations("tasks"), caught);
        if (refused) return { error: refused };
        console.error("tasks: a Polar button failed:", caught);
        return { error: await errorText("errors.polarPress") };
    }
}

export async function editCommentAction(
    taskId: string,
    commentId: string,
    body: string
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    const parsed = core.commentSchema.shape.body.safeParse(body);
    if (!parsed.success)
        return {
            error: await inputError(parsed.error.issues[0]?.message, "errors.writeSomething")
        };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "guest");
        await details.editComment(caller.id, commentId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveComment");
    }
}

export async function deleteCommentAction(
    taskId: string,
    commentId: string
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    try {
        const { role, spaceId } = await access.requireTask(caller, taskId, "guest");
        await details.deleteComment(
            caller.id,
            taskId,
            commentId,
            role === "owner" || role === "admin"
        );
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteComment");
    }
}

export async function resolveCommentAction(
    taskId: string,
    commentId: string,
    resolved: boolean
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "guest");
        await details.setCommentResolved(caller.id, taskId, commentId, resolved);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.updateComment");
    }
}

export async function createChecklistAction(
    taskId: string,
    name: string
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.checklistSchema.safeParse({ taskId, name });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterName") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.createChecklist(taskId, parsed.data.name);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.addChecklist");
    }
}

/** Rename a checklist. The same name rule as creating one. */
export async function renameChecklistAction(
    taskId: string,
    checklistId: string,
    name: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.checklistSchema.shape.name.safeParse(name);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterName") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.renameChecklist(taskId, checklistId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.renameChecklist");
    }
}

/** Reword a checklist step. The same name rule as adding one. */
export async function renameChecklistItemAction(
    taskId: string,
    itemId: string,
    name: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.taskName.safeParse(name);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterStep") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.renameChecklistItem(taskId, itemId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.renameStep");
    }
}

/** Reorder the checklists on a task after a drag. */
export async function moveChecklistAction(
    taskId: string,
    checklistId: string,
    move: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.checklistMoveSchema.safeParse(move);
    if (!parsed.success) return { error: await errorText("errors.dropPlace") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.moveChecklist(taskId, checklistId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.moveChecklist");
    }
}

/** Reorder a step, or move it into another checklist on the same task. */
export async function moveChecklistItemAction(
    taskId: string,
    itemId: string,
    move: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.checklistItemMoveSchema.safeParse(move);
    if (!parsed.success) return { error: await errorText("errors.dropPlace") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.moveChecklistItem(taskId, itemId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.moveStep");
    }
}

export async function deleteChecklistAction(
    taskId: string,
    checklistId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.deleteChecklist(taskId, checklistId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeChecklist");
    }
}

export async function addChecklistItemAction(
    taskId: string,
    checklistId: string,
    name: string
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.taskName.safeParse(name);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.enterStep") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.addChecklistItem(taskId, checklistId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.addStep");
    }
}

/** Ticking a step is the one write a guest may make, because it is how somebody
 *  reports what they did rather than reshaping the work. */
export async function setChecklistItemDoneAction(
    taskId: string,
    itemId: string,
    done: boolean
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "guest");
        await details.setChecklistItemDone(taskId, itemId, done);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.updateStep");
    }
}

export async function deleteChecklistItemAction(
    taskId: string,
    itemId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.deleteChecklistItem(taskId, itemId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeStep");
    }
}

/** Promote a checklist step to a task of its own in the same list. */
export async function promoteChecklistItemAction(
    taskId: string,
    itemId: string
): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    try {
        const { listId, spaceId } = await access.requireTask(caller, taskId, "member");
        const id = await details.promoteChecklistItem(taskId, itemId, (name) =>
            tasks.createTask(caller.id, spaceId, {
                listId,
                name,
                description: "",
                parentId: taskId,
                statusId: null,
                priority: "none",
                blockedUntil: null,
                blockedNote: "",
                assigneeIds: [],
                tagIds: [],
                startDate: null,
                dueDate: null,
                timed: false,
                timeEstimate: null,
                points: null,
                sprintId: null,
                milestone: false,
                recurrence: null
            })
        );
        refresh(caller, spaceId);
        return { id: id ?? undefined };
    } catch (caught) {
        return failure(caught, "errors.stepToTask");
    }
}

export async function addDependencyAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.dependencySchema.safeParse(input);
    if (!parsed.success) return { error: await errorText("errors.pickTaskToLink") };
    try {
        const { spaceId } = await access.requireTask(caller, parsed.data.taskId, "member");
        await details.addDependency(spaceId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.linkTasks");
    }
}

/** Reorder one of a task's dependency lists after a drag. */
export async function moveDependencyAction(
    taskId: string,
    dependencyId: string,
    move: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.dependencyMoveSchema.safeParse(move);
    if (!parsed.success) return { error: await errorText("errors.dropPlace") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.moveDependency(taskId, dependencyId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.moveLink");
    }
}

export async function removeDependencyAction(
    taskId: string,
    dependencyId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.removeDependency(taskId, dependencyId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeLink");
    }
}

export async function setCustomValueAction(
    taskId: string,
    fieldId: string,
    value: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await details.setCustomValue(spaceId, taskId, fieldId, value.slice(0, 5000));
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveValue");
    }
}

export async function addReminderAction(
    taskId: string,
    remindAt: string,
    note: string
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    const parsed = core.reminderSchema.safeParse({ taskId, remindAt, note });
    if (!parsed.success) return { error: await errorText("errors.pickDateTime") };
    try {
        await access.requireTask(caller, taskId, "guest");
        await details.addReminder(caller.id, taskId, parsed.data.remindAt, parsed.data.note);
        return {};
    } catch (caught) {
        return failure(caught, "errors.setReminder");
    }
}

/** The reader's own reminders on a task that have not gone off yet. */
export async function taskRemindersAction(
    taskId: string
): Promise<{ reminders?: { id: string; remindAt: string }[]; error?: string }> {
    const caller = await actor("tasks.read");
    if (!isUuid(taskId)) return { error: await errorText("errors.loadReminders") };
    try {
        await access.requireTask(caller, taskId, "guest");
        return { reminders: await details.pendingReminders(caller.id, taskId) };
    } catch (caught) {
        return failure(caught, "errors.loadReminders");
    }
}

/** Call off one of the reader's own reminders. Somebody else's id deletes nothing. */
export async function deleteReminderAction(reminderId: string): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    if (!isUuid(reminderId)) return { error: await errorText("errors.cancelReminder") };
    try {
        await details.deleteReminder(caller.id, reminderId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.cancelReminder");
    }
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

/**
 * What the share dialog opens with. Everyone who can read the task gets the
 * private link; the public one is only described to somebody who could turn it
 * on, so a guest is never handed a token to pass along.
 */
export async function getTaskShareAction(taskId: string): Promise<{
    privateUrl?: string;
    share?: shares.TaskShareView | null;
    canShare?: boolean;
    error?: string;
}> {
    const caller = await actor("tasks.read");
    try {
        const { role } = await access.requireTask(caller, taskId, "guest");
        const canShare = role === "owner" || role === "admin" || role === "member";
        return {
            privateUrl: await shares.taskLink(taskId),
            share: canShare ? await shares.getTaskShare(taskId) : null,
            canShare
        };
    } catch (caught) {
        return failure(caught, "errors.readSharing");
    }
}

export async function setTaskShareAction(input: unknown): Promise<{
    share?: shares.TaskShareView | null;
    error?: string;
}> {
    const caller = await actor();
    const parsed = core.taskShareSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkDetails") };
    try {
        await access.requireTask(caller, parsed.data.taskId, "member");
        const share = await shares.setTaskShare(caller.id, parsed.data);
        await recordAudit({
            actorId: caller.id,
            action: parsed.data.enabled ? "tasks.share.enable" : "tasks.share.disable",
            targetType: "task",
            targetId: parsed.data.taskId
        });
        return { share };
    } catch (caught) {
        return failure(caught, "errors.changePublicLink");
    }
}

export async function sendTaskShareAction(input: unknown): Promise<{
    sent?: string[];
    failures?: { recipient: string; reason: string }[];
    error?: string;
}> {
    const user = await requirePermission("tasks.manage");
    const caller: access.TaskActor = { id: user.id, isAdmin: user.isAdmin };
    const parsed = core.taskShareEmailSchema.safeParse(input);
    if (!parsed.success)
        return {
            error: await inputError(parsed.error.issues[0]?.message, "errors.chooseRecipients")
        };
    try {
        await access.requireTask(caller, parsed.data.taskId, "member");
        const delivery = await shares.sendTaskByEmail(
            { id: user.id, name: user.name },
            parsed.data
        );
        return { sent: delivery.sent, failures: delivery.failures };
    } catch (caught) {
        return failure(caught, "errors.sendTask");
    }
}

/** Sending through a messaging channel is replying through it, so it follows
 *  the Inbox's own permission as held now, not when the channel was connected. */
async function connectorSender(): Promise<access.TaskActor | null> {
    const user = await requirePermission("tasks.read");
    if (!(await sessionCan(user, "inbox.manage"))) return null;
    return { id: user.id, isAdmin: user.isAdmin };
}

/** The sender's own messaging apps a task can go out through. Empty, never an
 *  error, for somebody who has none or may no longer reply through them. */
export async function taskShareConnectorsAction(): Promise<{
    connectors: connectors.ShareConnector[];
}> {
    const caller = await connectorSender();
    if (!caller) return { connectors: [] };
    return { connectors: await connectors.shareConnectors(caller.id) };
}

/** Send a task's name and private link to one recipient through one of the
 *  sender's messaging apps. Anybody who can read the task and reply in the
 *  Inbox may hand on the link that only opens for people who could already
 *  read it. */
export async function sendTaskToConnectorAction(input: unknown): Promise<{ error?: string }> {
    const caller = await connectorSender();
    const parsed = connectors.shareConnectorSchema.safeParse(input);
    if (!parsed.success)
        return {
            error: await inputError(parsed.error.issues[0]?.message, "errors.chooseRecipients")
        };
    if (!caller) return { error: await errorText("errors.appGone") };
    try {
        await access.requireTask(caller, parsed.data.taskId, "guest");
        const task = await prisma.task.findUnique({
            where: { id: parsed.data.taskId },
            select: { name: true }
        });
        if (!task) return { error: await errorText("errors.taskGone") };
        const url = await shares.taskLink(parsed.data.taskId);
        const outcome = await connectors.sendTaskThroughConnector(caller, parsed.data, {
            name: task.name,
            url
        });
        if (outcome === "sent") return {};
        const keys: Record<Exclude<connectors.ConnectorSendResult, "sent">, TaskErrorKey> = {
            noChannel: "errors.appGone",
            badRecipient: "errors.checkRecipient",
            tooMany: "errors.sendingTooFast",
            failed: "errors.sendThroughApp"
        };
        return { error: await errorText(keys[outcome]) };
    } catch (caught) {
        return failure(caught, "errors.sendTask");
    }
}

// ---------------------------------------------------------------------------
// Attachments and commits
// ---------------------------------------------------------------------------

/** Uploading goes through /api/tasks/attachments, which streams the body; this
 *  is only the other half - taking one off again. */
export async function deleteAttachmentAction(
    taskId: string,
    attachmentId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        const owner = await files.attachmentTaskId(attachmentId);
        // The id came from the client, so it is checked against the task the
        // caller was actually cleared for.
        if (owner !== taskId) return { error: await errorText("errors.fileNotOnTask") };
        await files.deleteAttachment(attachmentId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeFile");
    }
}

export async function linkCommitAction(
    taskId: string,
    reference: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await commits.linkCommit(taskId, caller.id, reference.slice(0, 500));
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.linkCommit");
    }
}

export async function unlinkCommitAction(
    taskId: string,
    commitId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await commits.unlinkCommit(taskId, commitId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.unlinkCommit");
    }
}

// ---------------------------------------------------------------------------
// Time tracking
// ---------------------------------------------------------------------------

export async function startTimerAction(taskId: string): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "guest");
        await time.startTimer(caller.id, taskId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.startTimer");
    }
}

export async function stopTimerAction(): Promise<{ seconds?: number; error?: string }> {
    const caller = await actor("tasks.read");
    try {
        const { seconds, spaceId } = await time.stopTimer(caller.id);
        refresh(caller, spaceId);
        return { seconds };
    } catch (caught) {
        return failure(caught, "errors.stopTimer");
    }
}

export async function addTimeEntryAction(
    taskId: string,
    duration: string,
    note: string,
    billable: boolean
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    const minutes = core.parseDurationMinutes(duration);
    if (minutes === null || minutes <= 0) return { error: await errorText("errors.enterLength") };
    const parsed = core.timeEntrySchema.safeParse({
        taskId,
        duration: minutes * 60,
        note,
        billable
    });
    if (!parsed.success) return { error: await errorText("errors.checkEntry") };
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "guest");
        await time.addTimeEntry(caller.id, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.logTime");
    }
}

export async function deleteTimeEntryAction(
    taskId: string,
    entryId: string
): Promise<{ error?: string }> {
    const caller = await actor("tasks.read");
    try {
        const { role, spaceId } = await access.requireTask(caller, taskId, "guest");
        await time.deleteTimeEntry(
            caller.id,
            taskId,
            entryId,
            role === "owner" || role === "admin"
        );
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeEntry");
    }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export async function createViewAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.taskViewSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkView") };
    try {
        let spaceId: string;
        if (parsed.data.listId) {
            spaceId = (await access.requireList(caller, parsed.data.listId, "member")).spaceId;
        } else if (parsed.data.spaceId) {
            await access.requireSpace(caller, parsed.data.spaceId, "member");
            spaceId = parsed.data.spaceId;
        } else return { error: await errorText("errors.viewNeedsPlace") };
        const id = await views.createView(caller.id, parsed.data);
        refresh(caller, spaceId);
        return { id };
    } catch (caught) {
        return failure(caught, "errors.saveView");
    }
}

export async function updateViewAction(
    viewId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.taskViewSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkView") };
    try {
        const existing = await views.getView(viewId);
        if (!existing) return { error: await errorText("errors.viewGone") };
        const cleared = existing.listId
            ? await access.requireList(caller, existing.listId, "member")
            : {
                  spaceId: existing.spaceId as string,
                  role: await access.requireSpace(caller, existing.spaceId as string, "member")
              };
        await views.updateView(
            caller.id,
            viewId,
            parsed.data,
            cleared.role === "owner" || cleared.role === "admin"
        );
        refresh(caller, cleared.spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveView");
    }
}

export async function deleteViewAction(viewId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const existing = await views.getView(viewId);
        if (!existing) return {};
        const cleared = existing.listId
            ? await access.requireList(caller, existing.listId, "member")
            : {
                  spaceId: existing.spaceId as string,
                  role: await access.requireSpace(caller, existing.spaceId as string, "member")
              };
        await views.deleteView(
            caller.id,
            viewId,
            cleared.role === "owner" || cleared.role === "admin"
        );
        refresh(caller, cleared.spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeView");
    }
}

// ---------------------------------------------------------------------------
// Sprints and goals
// ---------------------------------------------------------------------------

export async function createSprintAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.sprintSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkDates") };
    try {
        // A sprint planning one folder is authorized against that folder, which
        // is what lets a project run its own sprints inside a shared space.
        if (parsed.data.folderId)
            await access.requireFolder(caller, parsed.data.folderId, "member");
        else await access.requireSpace(caller, parsed.data.spaceId, "member");
        await planning.createSprint(parsed.data);
        refresh(caller, parsed.data.spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.createSprint");
    }
}

export async function updateSprintAction(
    spaceId: string,
    sprintId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.sprintSchema.safeParse({ ...(input as object), spaceId });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkDates") };
    try {
        await access.requireSpace(caller, spaceId, "member");
        await planning.updateSprint(spaceId, sprintId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveSprint");
    }
}

export async function setSprintStatusAction(
    spaceId: string,
    sprintId: string,
    status: "planned" | "active" | "completed"
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "member");
        await planning.setSprintStatus(spaceId, sprintId, status);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.changeSprint");
    }
}

export async function deleteSprintAction(
    spaceId: string,
    sprintId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await planning.deleteSprint(spaceId, sprintId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteSprint");
    }
}

export async function setTaskSprintAction(
    taskId: string,
    sprintId: string | null
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { spaceId } = await access.requireTask(caller, taskId, "member");
        await planning.setTaskSprint(spaceId, taskId, sprintId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.moveThatTask");
    }
}

/**
 * Clear the caller for a goal they named by id, and answer where it lives.
 *
 * A goal either plans for a space, and then membership of that space is what
 * says who may move it, or it is somebody's own and only they may. The id
 * arrives from the browser like every other, so it is resolved here rather than
 * trusted - holding the instance permission says the app is available, never
 * that a particular goal is.
 */
async function requireGoal(caller: access.TaskActor, goalId: string): Promise<string | null> {
    const goal = await planning.goalOwner(goalId);
    if (!goal) throw new access.TaskAccessError("refusals.goalGone");
    if (goal.spaceId) {
        await access.requireSpace(caller, goal.spaceId, "member");
        return goal.spaceId;
    }
    if (goal.ownerId !== caller.id && !caller.isAdmin) throw new access.TaskAccessError();
    return null;
}

/** The same, for one of a goal's targets. */
async function requireGoalTarget(
    caller: access.TaskActor,
    targetId: string
): Promise<string | null> {
    const target = await planning.goalTargetOwner(targetId);
    if (!target) throw new access.TaskAccessError("refusals.targetGone");
    return requireGoal(caller, target.goalId);
}

export async function createGoalAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.goalSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkGoal") };
    try {
        if (parsed.data.spaceId) await access.requireSpace(caller, parsed.data.spaceId, "member");
        const id = await planning.createGoal(caller.id, parsed.data);
        refresh(caller, parsed.data.spaceId);
        return { id };
    } catch (caught) {
        return failure(caught, "errors.createGoal");
    }
}

export async function updateGoalAction(
    goalId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.goalSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkGoal") };
    try {
        // Both ends: the space the goal is in now, and the one the edit would
        // move it to. Checking only the destination would let anybody adopt a
        // goal out of a space they cannot see.
        const from = await requireGoal(caller, goalId);
        if (parsed.data.spaceId && parsed.data.spaceId !== from) {
            await access.requireSpace(caller, parsed.data.spaceId, "member");
        }
        await planning.updateGoal(goalId, parsed.data);
        refresh(caller, [from, parsed.data.spaceId]);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveGoal");
    }
}

export async function setGoalCompletedAction(
    goalId: string,
    completed: boolean
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const spaceId = await requireGoal(caller, goalId);
        await planning.setGoalCompleted(goalId, completed);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.updateGoal");
    }
}

export async function deleteGoalAction(goalId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const spaceId = await requireGoal(caller, goalId);
        await planning.deleteGoal(goalId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteGoal");
    }
}

export async function addGoalTargetAction(
    goalId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.goalTargetSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkTarget") };
    try {
        const spaceId = await requireGoal(caller, goalId);
        // A `tasks` target counts a list's finished work, so naming one is a read
        // of that list and takes the same clearance as looking at it.
        if (parsed.data.listId) await access.requireList(caller, parsed.data.listId, "guest");
        await planning.addGoalTarget(goalId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.addTarget");
    }
}

export async function setGoalTargetValueAction(
    targetId: string,
    value: number
): Promise<{ error?: string }> {
    const caller = await actor();
    if (!Number.isFinite(value)) return { error: await errorText("errors.enterNumber") };
    try {
        const spaceId = await requireGoalTarget(caller, targetId);
        await planning.setGoalTargetValue(targetId, value);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.updateTarget");
    }
}

export async function deleteGoalTargetAction(targetId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const spaceId = await requireGoalTarget(caller, targetId);
        await planning.deleteGoalTarget(targetId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeTarget");
    }
}

// ---------------------------------------------------------------------------
// Automations
// ---------------------------------------------------------------------------

export async function createAutomationAction(input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.automationSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkRule") };
    if (!parsed.data.spaceId) return { error: await errorText("errors.ruleNeedsSpace") };
    try {
        await access.requireSpace(caller, parsed.data.spaceId, "admin");
        await automations.createAutomation(parsed.data.spaceId, caller.id, parsed.data);
        refresh(caller, parsed.data.spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveRule");
    }
}

export async function updateAutomationAction(
    spaceId: string,
    automationId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.automationSchema.safeParse({ ...(input as object), spaceId });
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkRule") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await automations.updateAutomation(spaceId, automationId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveRule");
    }
}

export async function setAutomationEnabledAction(
    spaceId: string,
    automationId: string,
    enabled: boolean
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await automations.setAutomationEnabled(spaceId, automationId, enabled);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.changeRule");
    }
}

export async function deleteAutomationAction(
    spaceId: string,
    automationId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await automations.deleteAutomation(spaceId, automationId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeRule");
    }
}

// ---------------------------------------------------------------------------
// Docs and forms
// ---------------------------------------------------------------------------

export async function createDocAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.docSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkPage") };
    try {
        // A page written inside a folder is authorized against that folder; one
        // the space shares needs the space itself.
        if (parsed.data.folderId)
            await access.requireFolder(caller, parsed.data.folderId, "member");
        else if (parsed.data.spaceId)
            await access.requireSpace(caller, parsed.data.spaceId, "member");
        const id = await docs.createDoc(caller.id, parsed.data);
        refresh(caller, parsed.data.spaceId);
        return { id };
    } catch (caught) {
        return failure(caught, "errors.createPage");
    }
}

/**
 * Clear the caller for a page they named by id, and answer which space it is in.
 *
 * Where the page already sits is what decides this, not where the request says
 * it should go: a page inside a folder takes that folder, one the space shares
 * takes the space, and a page belonging to neither is the writer's own. Checking
 * only the payload would let anybody edit any page by describing it as theirs.
 */
async function requireDoc(caller: access.TaskActor, docId: string): Promise<string | null> {
    const doc = await docs.docOwner(docId);
    if (!doc) throw new access.TaskAccessError("refusals.pageGone");
    if (doc.folderId) return (await access.requireFolder(caller, doc.folderId, "member")).spaceId;
    if (doc.spaceId) {
        await access.requireSpace(caller, doc.spaceId, "member");
        return doc.spaceId;
    }
    if (doc.createdById !== caller.id && !caller.isAdmin) throw new access.TaskAccessError();
    return null;
}

export async function updateDocAction(docId: string, input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.docSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkPage") };
    try {
        // Both ends, because an edit can also move the page: where it is now, and
        // the folder or space it would land in.
        const from = await requireDoc(caller, docId);
        if (parsed.data.folderId)
            await access.requireFolder(caller, parsed.data.folderId, "member");
        else if (parsed.data.spaceId)
            await access.requireSpace(caller, parsed.data.spaceId, "member");
        await docs.updateDoc(caller.id, docId, parsed.data);
        refresh(caller, [from, parsed.data.spaceId]);
        return {};
    } catch (caught) {
        return failure(caught, "errors.savePage");
    }
}

export async function deleteDocAction(docId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const spaceId = await requireDoc(caller, docId);
        await docs.deleteDoc(docId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.deletePage");
    }
}

export async function createFormAction(
    spaceId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.formSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkForm") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await forms.createForm(spaceId, caller.id, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.createForm");
    }
}

export async function updateFormAction(
    spaceId: string,
    formId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.formSchema.safeParse(input);
    if (!parsed.success)
        return { error: await inputError(parsed.error.issues[0]?.message, "errors.checkForm") };
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await forms.updateForm(spaceId, formId, parsed.data);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveForm");
    }
}

export async function deleteFormAction(
    spaceId: string,
    formId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await access.requireSpace(caller, spaceId, "admin");
        await forms.deleteForm(spaceId, formId);
        refresh(caller, spaceId);
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeForm");
    }
}

// ---------------------------------------------------------------------------
// Handing work to an agent
// ---------------------------------------------------------------------------

/**
 * The two questions the handoff dialog has to ask, answered from Tasks.
 *
 * Here rather than reached for across in the Agents app, and not for tidiness: a
 * client component in Tasks that imports another app's server actions drags that
 * whole app's server graph into every screen - and into every test that renders
 * one. Tasks talks to Tasks.
 */
export async function agentHandoffChoicesAction(): Promise<{
    /** Whether this account may start agents at all: what both handoff
     *  buttons follow, and what the starts refuse on. */
    allowed: boolean;
    repos: { id: string; name: string }[];
    agents: AgentOption[];
    /** The same rows as the sources Code's model picker lists. */
    sources: CodeSource[];
}> {
    const user = await requirePermission("tasks.read");
    // An account with no standing in the Agents app is offered nothing rather
    // than being refused: the button is beside every task, and most people who
    // press it once are finding out what it does.
    const allowed = await sessionCan(user, "agents.manage");
    if (!allowed) return { allowed: false, repos: [], agents: [], sources: [] };
    // The first page only: the default and whether there are any. The picker
    // reads the rest through `agentHandoffRepoOptionsAction`.
    const [repos, agents] = await Promise.all([
        import("@/lib/agents/reachable-repos").then((repos) => repos.startRepoPage(user.id)),
        // With whether this account can sign each one in, for the same reason the
        // sessions screen carries it: a task handed to an agent nobody can sign
        // in is a task that goes quiet, and the board never learns why.
        agentOptionsFor(user.id)
    ]);
    return { allowed: true, repos: repos.items, agents, sources: codeSourcesFor(agents) };
}

/** A page of the repositories a task can be handed to an agent on. */
export async function agentHandoffRepoOptionsAction(
    input: unknown
): Promise<{ items: repoOptions.RepoOption[]; next: string | null } | { error: string }> {
    const user = await requirePermission("tasks.read");
    if (!(await sessionCan(user, "agents.manage"))) return { items: [], next: null };
    const parsed = repoOptions.repoOptionsInput.safeParse(input ?? {});
    if (!parsed.success) return { error: "invalid" };
    const { reachableRepoPage } = await import("@/lib/agents/reachable-repos");
    return reachableRepoPage(user.id, parsed.data);
}

/** Any object: the pick is checked by `resolvedStart`, the rest by the start. */
const handoffBodySchema = z.record(z.string(), z.unknown());

/** Start a session on a task. The Agents app owns what that means; this is the
 *  door to it from a task, and it is the same door the sessions screen uses.
 *  The engine is resolved here from the picked source and model, as Polar Code
 *  does, never taken from the client. */
export async function handTaskToAgentAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const user = await requirePermission("tasks.read");
    // Said in Tasks' words rather than thrown by the Agents app's own check.
    if (!(await sessionCan(user, "agents.manage")))
        return { error: await errorText("errors.agentRunNotAllowed") };
    const body = handoffBodySchema.safeParse(input ?? {});
    if (!body.success) return startSessionAction(input);
    const { finish: rawFinish, ...asked } = body.data;
    const finish = finishModeSchema
        .nullable()
        .catch(null)
        .parse(rawFinish ?? null);
    // A repository listed from GitHub with no row yet gets one now.
    const ref = repoOptions.repoRefSchema.safeParse(asked.repoId);
    if (ref.success) {
        const { pickedRepo } = await import("@/lib/agents/pick-repo");
        const repo = await pickedRepo(user.id, ref.data);
        if (!repo) return { error: await errorText("errors.agentRunNoRepo") };
        if ("error" in repo) return { error: repo.error };
        asked.repoId = repo.id;
    }
    const resolved = await resolvedStart(user, asked);
    if ("error" in resolved) return { error: resolved.error };
    const started = await startSessionAction(resolved.input);
    if (started.id && finish) {
        const { startFinish } = await import("@/lib/agents/session-finish");
        await startFinish(started.id, finish, typeof asked.prompt === "string" ? asked.prompt : "");
    }
    const taskId = body.data.taskId;
    if (started.id && typeof taskId === "string" && isUuid(taskId)) {
        // From here the task's status follows the session. Best effort: the
        // session is what was asked for, and it exists.
        try {
            const items = await import("@/lib/agents/task-items");
            await items.linkItem({ ownerId: user.id, itemId: taskId, sessionId: started.id });
        } catch (caught) {
            console.error("[tasks] could not link a task to its session", caught);
        }
    }
    return started;
}

/** The most tasks one run takes: `RUN_BOUNDS.maxTasks` in orchestration-plan. */
const RUN_ITEMS_MAX = 20;

const runFromTasksSchema = z
    .object({
        taskIds: z.array(z.string().uuid()).min(1).max(RUN_ITEMS_MAX),
        mode: z.enum(["coordinator", "workers"]),
        repoId: repoOptions.repoRefSchema,
        // Checked by `resolvedStart`, as a single handoff's is.
        pick: z.unknown(),
        brief: z.string().trim().max(4000).default(""),
        finish: finishModeSchema.nullable().default(null)
    })
    .strict();

/**
 * Start agents on a selection of tasks: one coordinator that takes them as its
 * plan, or one worker per task. Every task's status then follows the session
 * working on it (`lib/agents/task-items.ts`).
 *
 * Refused whole rather than started on part of the selection: a run over half
 * of what somebody picked is not what they asked for, and nobody would notice
 * which half.
 */
export async function startRunFromTasksAction(
    input: unknown
): Promise<{ runId?: string; sessionId?: string | null; error?: string }> {
    const user = await requirePermission("tasks.manage");
    if (!(await sessionCan(user, "agents.manage")))
        return { error: await errorText("errors.agentRunNotAllowed") };
    const parsed = runFromTasksSchema.safeParse(input ?? {});
    if (!parsed.success) return { error: await errorText("errors.agentRunInvalid") };
    const ids = [...new Set(parsed.data.taskIds)];
    // The writes the run makes are writes to these tasks, so editing them is
    // what is asked - the same rule a bulk edit applies.
    const writable = await access.writableTasks(
        { id: user.id, isAdmin: user.isAdmin },
        ids,
        "member"
    );
    if (writable.length !== ids.length)
        return { error: await errorText("errors.agentRunNoAccess") };
    const { pickedRepo } = await import("@/lib/agents/pick-repo");
    const repo = await pickedRepo(user.id, parsed.data.repoId);
    if (!repo) return { error: await errorText("errors.agentRunNoRepo") };
    if ("error" in repo) return { error: repo.error };
    const resolved = await resolvedStart(user, { pick: parsed.data.pick });
    if ("error" in resolved) return { error: resolved.error };
    const cli = core.agentCliIdSchema.safeParse(resolved.input.cli);
    if (!cli.success) return { error: await errorText("errors.agentRunInvalid") };
    const choice = core.sessionModelChoiceSchema.safeParse(resolved.input.modelChoice);
    const rows = await prisma.task.findMany({
        where: { id: { in: ids }, archived: false },
        select: {
            id: true,
            name: true,
            description: true,
            number: true,
            listId: true,
            space: { select: { prefix: true } }
        },
        take: RUN_ITEMS_MAX
    });
    if (rows.length !== ids.length) return { error: await errorText("errors.agentRunNoAccess") };
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = ids.map((id) => {
        const row = byId.get(id)!;
        return {
            id,
            reference: `${row.space.prefix}-${row.number}`,
            name: row.name,
            description: row.description,
            listId: row.listId
        };
    });
    const orchestration = await import("@/lib/agents/orchestration-service");
    try {
        const run = await orchestration.startRunFromItems({
            ownerId: user.id,
            repoId: repo.id,
            cli: cli.data,
            modelChoice: choice.success ? choice.data : null,
            mode: parsed.data.mode,
            items,
            brief: parsed.data.brief,
            finish: parsed.data.finish
        });
        revalidatePath(TASKS_PATH);
        return { runId: run.id, sessionId: run.sessionId };
    } catch (caught) {
        if (caught instanceof orchestration.OrchestrationRefusal) {
            const { agentText } = await import("@/lib/agents/words");
            return { error: agentText(await getTranslations("agents"), caught.message) };
        }
        console.error(caught);
        return { error: await errorText("errors.agentRunFailed") };
    }
}
