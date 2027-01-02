/**
 * What is open in Polar's workbench: tabs, the groups they sit in and how the
 * groups split the screen. Pure - every change is a function from one layout to
 * the next - so the server can validate what it stores and a test can walk any
 * sequence of drags without a browser.
 *
 * A layout is never invalid: a group with no tabs is removed with its split
 * (unless it is the last one), every tab is in exactly one group, and the
 * active and focused ids always name something that exists.
 */

import { z } from "zod";
import { ORDER_MOST } from "./projects";
import { commandSchema, QUICK_MAX } from "./quick-commands";

/** The most tabs one layout keeps open. */
export const MAX_TABS = 200;
/** The deepest a split nests: 2^6 groups is past any screen. */
const MAX_DEPTH = 12;
/** How far one side of a split can be squeezed. */
export const MIN_RATIO = 0.15;
/** Sessions that can be muted at once; the longest muted gives way. */
const MAX_MUTED = 500;
/** Closed tabs kept to be reopened. */
const MAX_CLOSED = 30;

export const TAB_COLORS = [
    "blue",
    "purple",
    "pink",
    "red",
    "orange",
    "yellow",
    "green",
    "teal",
    "gray"
] as const;
export type TabColor = (typeof TAB_COLORS)[number];

const id = z.string().min(1).max(100);

/**
 * What a tab shows. `session` tabs are Code sessions; the ones that name a
 * session and a view are that session's checkout seen another way.
 */
export const tabTargetSchema = z.discriminatedUnion("kind", [
    /** A new task or chat, before its first message. */
    z.object({
        kind: z.literal("new"),
        mode: z.enum(["chat", "code"]),
        projectId: id.nullish(),
        /** The repository a new task starts on, by `owner/name`. */
        repo: z.string().max(200).nullish()
    }),
    z.object({ kind: z.literal("chat"), threadId: id }),
    /** An always-on agent's page. */
    z.object({ kind: z.literal("agent"), agentId: id }),
    z.object({ kind: z.literal("session"), sessionId: id }),
    z.object({
        kind: z.literal("view"),
        sessionId: id,
        view: z.enum(["files", "changes", "terminal", "preview", "browser", "artifacts", "pull"]),
        /** Two terminals of one session are two tabs. */
        at: z.string().max(100).nullish()
    }),
    z.object({ kind: z.literal("file"), sessionId: id, path: z.string().min(1).max(4096) })
]);
export type TabTarget = z.infer<typeof tabTargetSchema>;

export const tabSchema = z.object({
    id,
    target: tabTargetSchema,
    /** The name it was given by hand; otherwise what it shows names it. */
    name: z.string().max(200).nullish(),
    /** The last name known for what it shows, drawn until that is read. */
    title: z.string().max(300).nullish(),
    color: z.enum(TAB_COLORS).nullish(),
    pinned: z.boolean().optional(),
    /** Opened by a single press and replaced by the next one, until kept. */
    preview: z.boolean().optional()
});
export type Tab = z.infer<typeof tabSchema>;

const groupSchema = z.object({ id, tabs: z.array(tabSchema).max(MAX_TABS), active: id.nullable() });
export type TabGroup = z.infer<typeof groupSchema>;

export type SplitDirection = "row" | "column";
export type LayoutNode =
    | { readonly type: "group"; readonly group: string }
    | {
          readonly type: "split";
          readonly direction: SplitDirection;
          readonly ratio: number;
          readonly first: LayoutNode;
          readonly second: LayoutNode;
      };

const nodeSchema: z.ZodType<LayoutNode> = z.lazy(() =>
    z.union([
        z.object({ type: z.literal("group"), group: id }),
        z.object({
            type: z.literal("split"),
            direction: z.enum(["row", "column"]),
            ratio: z.number().min(0).max(1),
            first: nodeSchema,
            second: nodeSchema
        })
    ])
);

const closedSchema = z.object({ tab: tabSchema, group: id, index: z.number().int().min(0) });

export const CARD_PARTS = ["agent", "branch", "pull", "activity"] as const;
export type CardPart = (typeof CARD_PARTS)[number];
export const NOTE_LENGTH = 500;
/** Past this the longest written note gives way. */
export const NOTES_MOST = 100;

const rawLayoutSchema = z.object({
    version: z.literal(1),
    root: nodeSchema,
    groups: z.array(groupSchema).min(1).max(MAX_TABS),
    focused: id,
    /** The tabs as they were last looked at, the latest first. */
    recent: z.array(id).max(MAX_TABS),
    closed: z.array(closedSchema).max(MAX_CLOSED),
    /** Saved commands, for every task or one repository's. */
    commands: z.array(commandSchema).max(QUICK_MAX).optional(),
    /** Sessions that raise no notifications (`lib/agents/agent-notices`). */
    muted: z.array(id).max(MAX_MUTED).optional(),
    /** Sessions in the order the person placed them. */
    order: z.array(id).max(ORDER_MOST).optional(),
    /** The sidebar's agents section above its projects. */
    agentsFirst: z.boolean().optional(),
    /** The sidebar's agents section is not shown. */
    agentsHidden: z.boolean().optional(),
    /** What a session's card leaves out. */
    cardHidden: z.array(z.enum(CARD_PARTS)).max(CARD_PARTS.length).optional(),
    /** A person's own words about a session, on its card. */
    notes: z
        .record(id, z.string().max(NOTE_LENGTH))
        .refine((notes) => Object.keys(notes).length <= NOTES_MOST)
        .optional()
});
export type WorkbenchLayout = z.infer<typeof rawLayoutSchema>;

export type DropZone = "center" | "left" | "right" | "up" | "down";

let counter = 0;
let given: { readonly ids: string[]; at: number } | null = null;
/** An id of its own; unique in a layout, not a secret. */
export function newId(prefix: string): string {
    const again = given?.ids[given.at];
    if (given && again?.startsWith(`${prefix}-`)) {
        given.at += 1;
        return again;
    }
    counter += 1;
    const fresh = `${prefix}-${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    if (given) given.ids.splice(given.at++, 0, fresh);
    return fresh;
}

/** Runs a change handing out the ids it was given the last time, and writes
 *  down in `ids` the ones it needs new. */
export function sameIds<T>(ids: string[], run: () => T): T {
    const outer = given;
    given = { ids, at: 0 };
    try {
        return run();
    } finally {
        given = outer;
    }
}

export function emptyLayout(): WorkbenchLayout {
    const group = newId("g");
    return {
        version: 1,
        root: { type: "group", group },
        groups: [{ id: group, tabs: [], active: null }],
        focused: group,
        recent: [],
        closed: []
    };
}

/** The groups a node holds, first to last as they are read on screen. */
export function groupsOf(node: LayoutNode): string[] {
    return node.type === "group"
        ? [node.group]
        : [...groupsOf(node.first), ...groupsOf(node.second)];
}

function depthOf(node: LayoutNode): number {
    return node.type === "group" ? 1 : 1 + Math.max(depthOf(node.first), depthOf(node.second));
}

/** `node` without the groups `keep` refuses, or null when none is left. */
function pruned(node: LayoutNode, keep: (group: string) => boolean): LayoutNode | null {
    if (node.type === "group") return keep(node.group) ? node : null;
    const first = pruned(node.first, keep);
    const second = pruned(node.second, keep);
    if (!first || !second) return first ?? second;
    return first === node.first && second === node.second ? node : { ...node, first, second };
}

/** Pinned tabs come first, whatever was asked. */
function pinnedFirst(tabs: readonly Tab[]): Tab[] {
    return [...tabs.filter((tab) => tab.pinned), ...tabs.filter((tab) => !tab.pinned)];
}

/** Put every promise at the top of this file back after a change. */
function settled(layout: WorkbenchLayout): WorkbenchLayout {
    const seen = new Set<string>();
    let groups = layout.groups.map((group) => {
        const tabs = pinnedFirst(group.tabs).filter((tab) => !seen.has(tab.id) && seen.add(tab.id));
        const active = tabs.some((tab) => tab.id === group.active)
            ? group.active
            : (layout.recent.find((recent) => tabs.some((tab) => tab.id === recent)) ??
              tabs.at(-1)?.id ??
              null);
        return { ...group, tabs, active };
    });
    const inTree = new Set(groupsOf(layout.root));
    groups = groups.filter((group) => inTree.has(group.id));
    const full = new Set(groups.filter((group) => group.tabs.length > 0).map((group) => group.id));
    let root = pruned(layout.root, (group) => full.has(group));
    if (!root) {
        const last = groups.find((group) => group.id === layout.focused) ?? groups[0];
        if (!last) return {
            ...emptyLayout(),
            closed: layout.closed,
            commands: layout.commands,
            muted: layout.muted,
            order: layout.order,
            agentsFirst: layout.agentsFirst,
            agentsHidden: layout.agentsHidden,
            cardHidden: layout.cardHidden,
            notes: layout.notes
        };
        root = { type: "group", group: last.id };
    }
    const order = groupsOf(root);
    groups = order.map((group) => groups.find((entry) => entry.id === group)!);
    return {
        ...layout,
        root,
        groups,
        focused: order.includes(layout.focused)
            ? layout.focused
            : (groupOfRecent(groups, layout.recent) ?? order[0]!),
        recent: [...new Set(layout.recent)].filter((entry) => seen.has(entry)),
        closed: layout.closed.slice(0, MAX_CLOSED)
    };
}

function groupOfRecent(groups: readonly TabGroup[], recent: readonly string[]): string | null {
    for (const tab of recent) {
        const group = groups.find((entry) => entry.tabs.some((each) => each.id === tab));
        if (group) return group.id;
    }
    return null;
}

/** A stored layout read back, or null when it is not one. A layout whose parts
 *  disagree - written by another build, cut short - is mended, not refused. */
export function parseLayout(raw: unknown): WorkbenchLayout | null {
    const parsed = rawLayoutSchema.safeParse(raw);
    if (!parsed.success) return null;
    const { root, groups } = parsed.data;
    const named = groupsOf(root);
    if (new Set(named).size !== named.length || depthOf(root) > MAX_DEPTH) return null;
    if (!named.every((group) => groups.some((entry) => entry.id === group))) return null;
    return settled(parsed.data);
}

/** A session's file or folder went from one place to another, or with `to` null
 *  away: the tabs showing it follow, and cannot be reopened where they were. */
export function movePaths(
    layout: WorkbenchLayout,
    sessionId: string,
    from: string,
    to: string | null
): WorkbenchLayout {
    const moved = ({ target }: Tab): string | null =>
        target.kind === "file" &&
        target.sessionId === sessionId &&
        (target.path === from || target.path.startsWith(`${from}/`))
            ? target.path
            : null;
    const tabs = layout.groups.flatMap((group) => group.tabs).filter((tab) => moved(tab) !== null);
    let next = layout;
    if (to === null) for (const tab of tabs) next = closeTabs(next, [tab.id]);
    else
        for (const tab of tabs)
            next = mapTab(next, tab.id, (each) => ({
                ...each,
                target: { kind: "file", sessionId, path: to + moved(each)!.slice(from.length) }
            }));
    const closed = next.closed.filter(({ tab }) => moved(tab) === null);
    return closed.length === next.closed.length ? next : { ...next, closed };
}

/** One string per thing a tab can show, so opening it twice finds the first. */
export function targetKey(target: TabTarget): string {
    switch (target.kind) {
        case "new":
            return `new:${target.mode}:${target.projectId ?? target.repo ?? ""}`;
        case "chat":
            return `chat:${target.threadId}`;
        case "agent":
            return `agent:${target.agentId}`;
        case "session":
            return `session:${target.sessionId}`;
        case "view":
            return `view:${target.sessionId}:${target.view}:${target.at ?? ""}`;
        case "file":
            return `file:${target.sessionId}:${target.path}`;
    }
}

export function findTab(
    layout: WorkbenchLayout,
    tabId: string
): { tab: Tab; group: TabGroup; index: number } | null {
    for (const group of layout.groups) {
        const index = group.tabs.findIndex((tab) => tab.id === tabId);
        if (index >= 0) return { tab: group.tabs[index]!, group, index };
    }
    return null;
}

/** The tab already showing `target`, the focused group's first. */
export function findTarget(
    layout: WorkbenchLayout,
    target: TabTarget
): { tab: Tab; group: TabGroup } | null {
    const key = targetKey(target);
    const order = [...layout.groups].sort(
        (a, b) => Number(b.id === layout.focused) - Number(a.id === layout.focused)
    );
    for (const group of order) {
        const tab = group.tabs.find((each) => targetKey(each.target) === key);
        if (tab) return { tab, group };
    }
    return null;
}

function mapGroup(
    layout: WorkbenchLayout,
    groupId: string,
    change: (group: TabGroup) => TabGroup
): WorkbenchLayout {
    return {
        ...layout,
        groups: layout.groups.map((group) => (group.id === groupId ? change(group) : group))
    };
}

function mapTab(
    layout: WorkbenchLayout,
    tabId: string,
    change: (tab: Tab) => Tab
): WorkbenchLayout {
    const found = findTab(layout, tabId);
    if (!found) return layout;
    return settled(
        mapGroup(layout, found.group.id, (group) => ({
            ...group,
            tabs: group.tabs.map((tab) => (tab.id === tabId ? change(tab) : tab))
        }))
    );
}

/** Show a tab: active in its group, its group focused, first in the recents. */
export function activate(layout: WorkbenchLayout, tabId: string): WorkbenchLayout {
    const found = findTab(layout, tabId);
    if (!found) return layout;
    if (
        found.group.active === tabId &&
        layout.focused === found.group.id &&
        layout.recent[0] === tabId
    )
        return layout;
    return {
        ...mapGroup(layout, found.group.id, (group) => ({ ...group, active: tabId })),
        focused: found.group.id,
        recent: [tabId, ...layout.recent.filter((entry) => entry !== tabId)]
    };
}

/** What another device stored, still showing here what `was` shows here: which
 *  tab somebody is looking at is each screen's own. */
export function lookingAt(layout: WorkbenchLayout, was: WorkbenchLayout): WorkbenchLayout {
    const focused = was.groups.find((group) => group.id === was.focused);
    return [...was.groups.filter((group) => group !== focused), focused].reduce(
        (next, group) => (group?.active ? activate(next, group.active) : next),
        layout
    );
}

export function focusGroup(layout: WorkbenchLayout, groupId: string): WorkbenchLayout {
    if (layout.focused === groupId || !layout.groups.some((group) => group.id === groupId))
        return layout;
    const active = layout.groups.find((group) => group.id === groupId)?.active;
    return active ? activate(layout, active) : { ...layout, focused: groupId };
}

export interface OpenOptions {
    readonly title?: string | null;
    /** The group to open in; the focused one otherwise. */
    readonly group?: string;
    readonly index?: number;
    /** Open even when the same thing is open already. */
    readonly again?: boolean;
    /** Replace the group's tab that is only a preview. */
    readonly preview?: boolean;
    /** Leave what is on screen where it is. */
    readonly background?: boolean;
}

/** Open `target`, or show the tab that already has it. */
export function openTab(
    layout: WorkbenchLayout,
    target: TabTarget,
    options: OpenOptions = {}
): WorkbenchLayout {
    const open = options.again ? null : findTarget(layout, target);
    if (open) {
        const kept =
            open.tab.preview && !options.preview
                ? mapTab(layout, open.tab.id, (tab) => ({ ...tab, preview: false }))
                : layout;
        return options.background ? kept : activate(kept, open.tab.id);
    }
    if (layout.groups.reduce((sum, group) => sum + group.tabs.length, 0) >= MAX_TABS) return layout;
    const groupId = layout.groups.some((group) => group.id === options.group)
        ? options.group!
        : layout.focused;
    const tab: Tab = {
        id: newId("t"),
        target,
        title: options.title ?? null,
        ...(options.preview ? { preview: true } : {})
    };
    const next = mapGroup(layout, groupId, (group) => {
        const replaced = options.preview ? group.tabs.findIndex((each) => each.preview) : -1;
        const tabs = group.tabs.filter((_, index) => index !== replaced);
        // Beside the tab it was opened from, as every editor and browser does.
        const beside = tabs.findIndex((each) => each.id === group.active) + 1 || tabs.length;
        const at = replaced >= 0 ? replaced : (options.index ?? beside);
        tabs.splice(Math.min(at, tabs.length), 0, tab);
        return { ...group, tabs, active: group.active ?? tab.id };
    });
    return options.background ? settled(next) : activate(settled(next), tab.id);
}

/** Point a tab at something else in place: a new chat that got its first
 *  message, a session continued as another. Keeps its name, color and pin. */
export function retarget(
    layout: WorkbenchLayout,
    tabId: string,
    target: TabTarget,
    title?: string | null
): WorkbenchLayout {
    return mapTab(layout, tabId, (tab) =>
        targetKey(tab.target) === targetKey(target) && (title === undefined || title === tab.title)
            ? tab
            : { ...tab, target, title: title === undefined ? tab.title : title, preview: false }
    );
}

/** Close tabs together. A pinned one closes only when it is named by itself. */
export function closeTabs(layout: WorkbenchLayout, tabIds: readonly string[]): WorkbenchLayout {
    const alone = tabIds.length === 1;
    const going = new Set(
        tabIds.filter((tabId) => {
            const found = findTab(layout, tabId);
            return found !== null && (alone || !found.tab.pinned);
        })
    );
    if (going.size === 0) return layout;
    const closed = layout.groups.flatMap((group) =>
        group.tabs.flatMap((tab, index) =>
            // An untouched "new" tab has nothing to come back to.
            going.has(tab.id) && tab.target.kind !== "new" ? [{ tab, group: group.id, index }] : []
        )
    );
    return settled({
        ...layout,
        groups: layout.groups.map((group) => {
            const tabs = group.tabs.filter((tab) => !going.has(tab.id));
            if (tabs.length === group.tabs.length) return group;
            if (group.active === null || !going.has(group.active)) return { ...group, tabs };
            // The neighbor takes its place: the next one, else the one before.
            const at = group.tabs.findIndex((tab) => tab.id === group.active);
            const next =
                group.tabs.slice(at + 1).find((tab) => !going.has(tab.id)) ??
                group.tabs
                    .slice(0, at)
                    .reverse()
                    .find((tab) => !going.has(tab.id));
            return { ...group, tabs, active: next?.id ?? null };
        }),
        recent: layout.recent.filter((entry) => !going.has(entry)),
        closed: [...closed.reverse(), ...layout.closed]
    });
}

export type CloseScope = "others" | "left" | "right" | "all";

/** The tabs a "Close ..." of one tab's menu names, pinned ones left out. */
export function closeScope(layout: WorkbenchLayout, tabId: string, scope: CloseScope): string[] {
    const found = findTab(layout, tabId);
    if (!found) return [];
    return found.group.tabs
        .filter((tab, index) => {
            if (tab.pinned) return false;
            if (scope === "others") return tab.id !== tabId;
            if (scope === "left") return index < found.index;
            if (scope === "right") return index > found.index;
            return true;
        })
        .map((tab) => tab.id);
}

/** Bring back the tab closed last, where it was when its group is still there. */
export function reopenClosed(layout: WorkbenchLayout): WorkbenchLayout {
    const [last, ...closed] = layout.closed;
    if (!last) return layout;
    const without = { ...layout, closed };
    if (findTarget(layout, last.tab.target)) return openTab(without, last.tab.target);
    const groupId = layout.groups.some((group) => group.id === last.group)
        ? last.group
        : layout.focused;
    return activate(
        settled(
            mapGroup(without, groupId, (group) => {
                const tabs = [...group.tabs];
                tabs.splice(Math.min(last.index, tabs.length), 0, last.tab);
                return { ...group, tabs };
            })
        ),
        last.tab.id
    );
}

/** Move a tab to a place in a group, its own or another. `index` counts the
 *  group's tabs as they are drawn, the moved one included. */
export function moveTab(
    layout: WorkbenchLayout,
    tabId: string,
    groupId: string,
    index: number
): WorkbenchLayout {
    const found = findTab(layout, tabId);
    if (!found || !layout.groups.some((group) => group.id === groupId)) return layout;
    const at = found.group.id === groupId && found.index < index ? index - 1 : index;
    if (found.group.id === groupId && at === found.index) return activate(layout, tabId);
    const taken = mapGroup(layout, found.group.id, (group) => ({
        ...group,
        tabs: group.tabs.filter((tab) => tab.id !== tabId)
    }));
    return activate(
        settled(
            mapGroup(taken, groupId, (group) => {
                const tabs = [...group.tabs];
                tabs.splice(Math.max(0, Math.min(at, tabs.length)), 0, {
                    ...found.tab,
                    preview: false
                });
                return { ...group, tabs };
            })
        ),
        tabId
    );
}

function splitNode(
    node: LayoutNode,
    groupId: string,
    zone: Exclude<DropZone, "center">,
    added: string
): LayoutNode {
    if (node.type === "split")
        return {
            ...node,
            first: splitNode(node.first, groupId, zone, added),
            second: splitNode(node.second, groupId, zone, added)
        };
    if (node.group !== groupId) return node;
    const fresh: LayoutNode = { type: "group", group: added };
    const before = zone === "left" || zone === "up";
    return {
        type: "split",
        direction: zone === "left" || zone === "right" ? "row" : "column",
        ratio: 0.5,
        first: before ? fresh : node,
        second: before ? node : fresh
    };
}

/** Split `groupId` on one side and put a tab there: one already open, moved, or
 *  a new one. Splitting a group off its only tab changes nothing. */
export function splitWith(
    layout: WorkbenchLayout,
    groupId: string,
    zone: Exclude<DropZone, "center">,
    what:
        { readonly tabId: string } | { readonly target: TabTarget; readonly title?: string | null }
): WorkbenchLayout {
    const group = layout.groups.find((entry) => entry.id === groupId);
    if (!group || depthOf(layout.root) >= MAX_DEPTH) return layout;
    const moved = "tabId" in what ? findTab(layout, what.tabId) : null;
    if ("tabId" in what && !moved) return layout;
    if (moved && moved.group.id === groupId && group.tabs.length === 1) return layout;
    const tab: Tab = moved
        ? { ...moved.tab, preview: false }
        : {
              id: newId("t"),
              target: (what as { target: TabTarget }).target,
              title: (what as { title?: string | null }).title ?? null
          };
    const added = newId("g");
    return activate(
        settled({
            ...layout,
            root: splitNode(layout.root, groupId, zone, added),
            groups: [
                ...layout.groups.map((entry) => ({
                    ...entry,
                    tabs: entry.tabs.filter((each) => each.id !== tab.id)
                })),
                { id: added, tabs: [tab], active: tab.id }
            ]
        }),
        tab.id
    );
}

/** Where a tab dropped on the body of a group goes. */
export function dropTab(
    layout: WorkbenchLayout,
    tabId: string,
    groupId: string,
    zone: DropZone
): WorkbenchLayout {
    if (zone !== "center") return splitWith(layout, groupId, zone, { tabId });
    const found = findTab(layout, tabId);
    const group = layout.groups.find((entry) => entry.id === groupId);
    if (!found || !group || found.group.id === groupId) return layout;
    return moveTab(layout, tabId, groupId, group.tabs.length);
}

/** The task an untouched new tab of `groupId` can borrow: the one on screen in
 *  the pane read before it, else in the next one that shows a task. */
export function borrowedSession(layout: WorkbenchLayout, groupId: string): string | null {
    const order = groupsOf(layout.root);
    const at = order.indexOf(groupId);
    if (at < 0) return null;
    for (const id of [...order.slice(0, at).reverse(), ...order.slice(at + 1)]) {
        const group = layout.groups.find((entry) => entry.id === id);
        const target = group?.tabs.find((tab) => tab.id === group.active)?.target;
        if (target && "sessionId" in target) return target.sessionId;
    }
    return null;
}

/** A new tab becomes a view of a borrowed task. A tab already showing that view
 *  comes to this pane instead of being opened twice. */
export function borrowInto(
    layout: WorkbenchLayout,
    tabId: string,
    target: Extract<TabTarget, { kind: "view" }>
): WorkbenchLayout {
    const here = findTab(layout, tabId);
    if (!here) return layout;
    const there = findTarget(layout, target);
    if (!there) return retarget(layout, tabId, target, null);
    const moved = moveTab(layout, there.tab.id, here.group.id, here.index);
    return activate(closeTabs(moved, [tabId]), there.tab.id);
}

/** Every tab of a group into the group beside it. */
/**
 * Something dragged in from a list, put where it was let go: on a strip at that
 * place, in a pane's middle, or split off one of its edges. One already open is
 * moved there rather than opened twice.
 */
export function dropNew(
    layout: WorkbenchLayout,
    target: TabTarget,
    title: string,
    to:
        | { readonly kind: "strip"; readonly group: string; readonly index: number }
        | { readonly kind: "body"; readonly group: string; readonly zone: DropZone }
): WorkbenchLayout {
    const open = findTarget(layout, target);
    if (open)
        return to.kind === "strip"
            ? moveTab(layout, open.tab.id, to.group, to.index)
            : dropTab(layout, open.tab.id, to.group, to.zone);
    if (to.kind === "body" && to.zone !== "center")
        return splitWith(layout, to.group, to.zone, { target, title });
    const added = openTab(layout, target, { group: to.group, title });
    const tab = findTarget(added, target);
    return to.kind === "strip" && tab ? moveTab(added, tab.tab.id, to.group, to.index) : added;
}

export function mergeGroup(layout: WorkbenchLayout, groupId: string): WorkbenchLayout {
    const order = groupsOf(layout.root);
    const at = order.indexOf(groupId);
    const into = order[at - 1] ?? order[at + 1];
    const group = layout.groups.find((entry) => entry.id === groupId);
    if (at < 0 || !into || !group) return layout;
    const next = settled({
        ...layout,
        groups: layout.groups.map((entry) =>
            entry.id === into
                ? { ...entry, tabs: [...entry.tabs, ...group.tabs] }
                : entry.id === groupId
                  ? { ...entry, tabs: [] }
                  : entry
        )
    });
    return group.active ? activate(next, group.active) : next;
}

/** The split at `path` ("first.second") given a new share for its first side. */
export function resizeSplit(layout: WorkbenchLayout, path: string, ratio: number): WorkbenchLayout {
    const clamped = Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, ratio));
    const steps = path === "" ? [] : path.split(".");
    const walk = (node: LayoutNode, at: number): LayoutNode => {
        if (node.type === "group") return node;
        if (at === steps.length) return node.ratio === clamped ? node : { ...node, ratio: clamped };
        const side = steps[at] === "second" ? "second" : "first";
        const child = walk(node[side], at + 1);
        return child === node[side] ? node : { ...node, [side]: child };
    };
    const root = walk(layout.root, 0);
    return root === layout.root ? layout : { ...layout, root };
}

/** Every split shared equally among the groups along it. */
export function equalize(layout: WorkbenchLayout): WorkbenchLayout {
    const along = (node: LayoutNode, direction: SplitDirection): number =>
        node.type === "split" && node.direction === direction
            ? along(node.first, direction) + along(node.second, direction)
            : 1;
    const walk = (node: LayoutNode): LayoutNode => {
        if (node.type === "group") return node;
        const first = along(node.first, node.direction);
        const second = along(node.second, node.direction);
        return {
            ...node,
            ratio: Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, first / (first + second))),
            first: walk(node.first),
            second: walk(node.second)
        };
    };
    return { ...layout, root: walk(layout.root) };
}

export function editTab(
    layout: WorkbenchLayout,
    tabId: string,
    change: Partial<Pick<Tab, "name" | "title" | "color" | "pinned" | "preview">>
): WorkbenchLayout {
    return mapTab(layout, tabId, (tab) => ({
        ...tab,
        ...change,
        // Something done to a preview by hand keeps it open.
        ...(change.name || change.color || change.pinned ? { preview: false } : {})
    }));
}

/** One place along its own strip, stopping at the ends. */
export function shiftTab(layout: WorkbenchLayout, tabId: string, step: 1 | -1): WorkbenchLayout {
    const found = findTab(layout, tabId);
    const to = found ? found.index + step : -1;
    if (!found || to < 0 || to >= found.group.tabs.length) return layout;
    return mapGroup(layout, found.group.id, (group) => {
        const tabs = [...group.tabs];
        tabs.splice(found.index, 1);
        tabs.splice(to, 0, found.tab);
        return { ...group, tabs };
    });
}

/** The tab at a position of the focused strip; 9 is the last one, as in a browser. */
export function activateAt(layout: WorkbenchLayout, position: number): WorkbenchLayout {
    const group = layout.groups.find((entry) => entry.id === layout.focused);
    const tab = position === 9 ? group?.tabs.at(-1) : group?.tabs[position - 1];
    return tab ? activate(layout, tab.id) : layout;
}

/** Every open tab for the switcher: the one on screen, then as last looked at. */
export function switcherTabs(layout: WorkbenchLayout): Tab[] {
    const all = new Map(
        layout.groups.flatMap((group) => group.tabs.map((tab) => [tab.id, tab] as const))
    );
    const ids = [
        ...layout.recent.filter((id) => all.has(id)),
        ...[...all.keys()].filter((id) => !layout.recent.includes(id))
    ];
    return ids.map((id) => all.get(id)!);
}

/** The next tab along the strip, round the ends. */
export function cycleTab(layout: WorkbenchLayout, step: 1 | -1): WorkbenchLayout {
    const group = layout.groups.find((entry) => entry.id === layout.focused);
    if (!group || group.tabs.length < 2) return layout;
    const at = group.tabs.findIndex((tab) => tab.id === group.active);
    return activate(layout, group.tabs[(at + step + group.tabs.length) % group.tabs.length]!.id);
}

/** The group beside the focused one, in reading order. */
export function cycleGroup(layout: WorkbenchLayout, step: 1 | -1): WorkbenchLayout {
    const order = groupsOf(layout.root);
    const at = order.indexOf(layout.focused);
    return focusGroup(layout, order[(at + step + order.length) % order.length]!);
}

export interface GroupRect {
    readonly group: string;
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}
export interface SeamRect {
    readonly path: string;
    readonly direction: SplitDirection;
    readonly ratio: number;
    /** The split's own box, which its ratio is a share of. */
    readonly box: Omit<GroupRect, "group">;
}

/**
 * Where everything goes, in shares of the whole (0 to 1). Flat rather than
 * nested, so a tab's content keeps its place in the page - and with it its
 * terminal, its draft and its scroll - however the splits around it change.
 */
export function placed(root: LayoutNode): { groups: GroupRect[]; seams: SeamRect[] } {
    const groups: GroupRect[] = [];
    const seams: SeamRect[] = [];
    const walk = (node: LayoutNode, box: Omit<GroupRect, "group">, path: string): void => {
        if (node.type === "group") {
            groups.push({ group: node.group, ...box });
            return;
        }
        const { direction, ratio } = node;
        seams.push({ path, direction, ratio, box });
        const row = direction === "row";
        const under = (side: string) => (path ? `${path}.${side}` : side);
        walk(
            node.first,
            row ? { ...box, width: box.width * ratio } : { ...box, height: box.height * ratio },
            under("first")
        );
        walk(
            node.second,
            row
                ? { ...box, left: box.left + box.width * ratio, width: box.width * (1 - ratio) }
                : { ...box, top: box.top + box.height * ratio, height: box.height * (1 - ratio) },
            under("second")
        );
    };
    walk(root, { left: 0, top: 0, width: 1, height: 1 }, "");
    return { groups, seams };
}

/** Which part of a group's body a point is over: the middle joins the group,
 *  an edge splits it, and the sides win the corners. */
export function dropZone(
    box: { left: number; top: number; width: number; height: number },
    point: { x: number; y: number }
): DropZone {
    const x = (point.x - box.left) / box.width;
    const y = (point.y - box.top) / box.height;
    if (x < 0.2) return "left";
    if (x > 0.8) return "right";
    if (y < 0.2) return "up";
    if (y > 0.8) return "down";
    return "center";
}

/** Mutes a session's notifications, or lets them through again. */
export function setMuted(layout: WorkbenchLayout, sessionId: string, on: boolean): WorkbenchLayout {
    const muted = layout.muted ?? [];
    if (muted.includes(sessionId) === on) return layout;
    return {
        ...layout,
        muted: on
            ? [...muted, sessionId].slice(-MAX_MUTED)
            : muted.filter((each) => each !== sessionId)
    };
}

/** Writes or, with nothing written, removes the note of a session. */
export function setNote(layout: WorkbenchLayout, sessionId: string, text: string): WorkbenchLayout {
    const note = text.trim().slice(0, NOTE_LENGTH);
    const { [sessionId]: had, ...others } = layout.notes ?? {};
    if (note === (had ?? "")) return layout;
    const kept = Object.entries(others).slice(-(NOTES_MOST - 1));
    return { ...layout, notes: Object.fromEntries(note ? [...kept, [sessionId, note]] : kept) };
}

export function toggleCardPart(layout: WorkbenchLayout, part: CardPart): WorkbenchLayout {
    const hidden = layout.cardHidden ?? [];
    return {
        ...layout,
        cardHidden: hidden.includes(part)
            ? hidden.filter((each) => each !== part)
            : [...hidden, part]
    };
}
