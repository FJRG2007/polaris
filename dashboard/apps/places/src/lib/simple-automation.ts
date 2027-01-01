/**
 * The part of a central automation graph the simple builder can show and
 * change: blocks of "When" (triggers, any of which starts it), "Only if" (one
 * group of conditions) and "Do" (steps), each block its own, and a "Finally"
 * chain of steps. Anything else - branches, loops, rooms and
 * floors as targets, another app's steps - is not read, and stays with the
 * canvas, so nothing somebody built is ever flattened or dropped.
 *
 * Writing keeps every node it did not change (its id, name, note and place on
 * the canvas) and keeps the shape it was read in: a chain stays a chain, steps
 * side by side stay side by side.
 *
 * Pure and client-safe.
 */

import * as auto from "./automation-kinds";
import * as nodes from "./automation-nodes";
import type { AutomationGraph, GraphEdge, GraphNode } from "@polaris/core";

export const MANUAL_TYPE = "core.manual";
const DEVICE_STEP_TYPE = nodes.stepNodeType("device");

const SIMPLE_TRIGGERS: readonly string[] = [
    MANUAL_TYPE,
    ...(["change", "stays", "threshold", "time", "sun"] as const).map(nodes.triggerNodeType)
];
const SIMPLE_STEPS: readonly string[] = (["device", "notify", "run"] as const).map(
    nodes.stepNodeType
);

/** What a device step can be told here; anything else needs the full editor. */
export const SIMPLE_ACTIONS = [
    "turn-on",
    "turn-off",
    "toggle",
    "lock",
    "unlock",
    "unlatch",
    "set-temperature",
    "set-option",
    "backlight-on",
    "backlight-off",
    "mirror"
] as const satisfies readonly auto.StepDeviceAction[];
export type SimpleAction = (typeof SIMPLE_ACTIONS)[number];

const SIMPLE_ATTRIBUTES: readonly string[] = ["state", "reading", "door"];
const SIMPLE_CONDITIONS: readonly string[] = ["device", "time", "weekday", "sun"];

export interface SimpleAutomation {
    readonly triggers: readonly GraphNode[];
    readonly check: GraphNode | null;
    readonly steps: readonly GraphNode[];
    /** Steps each start from what comes before them all, rather than one after another. */
    readonly parallel: boolean;
}

export function configOf(node: GraphNode): Record<string, unknown> {
    return (node.config ?? {}) as Record<string, unknown>;
}

/** The devices a block names: its own and the others in its set. */
export function devicesOf(config: Record<string, unknown>): string[] {
    return auto.deviceTargets({
        deviceId: typeof config.deviceId === "string" ? config.deviceId : "",
        targets: Array.isArray(config.targets)
            ? (config.targets as { kind: string; id: string }[])
            : undefined
    });
}

/** A block pointed at these devices. */
export function withDevices(
    config: Record<string, unknown>,
    ids: readonly string[]
): Record<string, unknown> {
    const unique = [...new Set(ids.filter(Boolean))];
    const { targets: _was, deviceId: _one, ...rest } = config;
    return {
        ...rest,
        deviceId: unique[0] ?? "",
        ...(unique.length > 1 ? { targets: unique.map((id) => ({ kind: "device", id })) } : {})
    };
}

/** Only devices named one by one: a room or a floor is the full editor's. */
function plainTargets(config: Record<string, unknown>): boolean {
    const targets = (config.targets ?? []) as { kind?: string }[];
    const excluded = (config.exclude ?? []) as unknown[];
    const only = (config.only ?? []) as unknown[];
    return (
        targets.every((ref) => ref.kind === "device") &&
        excluded.length === 0 &&
        only.length === 0 &&
        config.behaviour === undefined &&
        config.quantifier === undefined
    );
}

function simpleTrigger(node: GraphNode): boolean {
    if (!SIMPLE_TRIGGERS.includes(node.type)) return false;
    const config = configOf(node);
    if (!plainTargets(config)) return false;
    if (config.attribute !== undefined && !SIMPLE_ATTRIBUTES.includes(String(config.attribute)))
        return false;
    // "From" is shown only as the other end of what it changes to.
    const from = config.from;
    if (typeof from === "string" && from !== "" && (!config.to || config.attribute !== "state"))
        return false;
    return config.measure === undefined && config.upper === undefined;
}

export function conditionItems(check: GraphNode | null): auto.Condition[] {
    const groups = (check ? (configOf(check).groups ?? []) : []) as auto.ConditionGroup[];
    return [...(groups[0]?.items ?? [])];
}

function simpleCheck(node: GraphNode): boolean {
    const groups = (configOf(node).groups ?? []) as auto.ConditionGroup[];
    if (groups.length !== 1) return false;
    return groups[0]!.items.every((item) => {
        const config = item as unknown as Record<string, unknown>;
        if (!SIMPLE_CONDITIONS.includes(item.kind) || !plainTargets(config)) return false;
        if (item.kind !== "device") return true;
        return (
            !item.negate &&
            item.forMinutes === undefined &&
            SIMPLE_ATTRIBUTES.includes(item.attribute)
        );
    });
}

function simpleStep(node: GraphNode): boolean {
    if (!SIMPLE_STEPS.includes(node.type)) return false;
    if (node.type !== DEVICE_STEP_TYPE) return true;
    const does = configOf(node).do;
    return does === undefined || (SIMPLE_ACTIONS as readonly string[]).includes(String(does));
}

function wiring(
    triggers: readonly GraphNode[],
    check: GraphNode | null,
    steps: readonly GraphNode[],
    parallel: boolean
): GraphEdge[] {
    const edge = (from: string, to: string, port = "next"): GraphEdge => ({
        from: { node: from, port },
        to: { node: to }
    });
    const opening = parallel ? steps : steps.slice(0, 1);
    const firsts = check ? [check] : opening;
    const out = triggers.flatMap((trigger) => firsts.map((first) => edge(trigger.id, first.id)));
    if (check) out.push(...opening.map((step) => edge(check.id, step.id, "then")));
    if (!parallel) out.push(...steps.slice(1).map((step, at) => edge(steps[at]!.id, step.id)));
    return out;
}

const keyOf = (edge: GraphEdge) => `${edge.from.node} ${edge.from.port} ${edge.to.node}`;

function sameEdges(left: readonly GraphEdge[], right: readonly GraphEdge[]): boolean {
    if (left.length !== right.length) return false;
    const keys = new Set(left.map(keyOf));
    return right.every((edge) => keys.has(keyOf(edge)));
}

/** The steps in the order a chain runs them, or null when they are not one chain. */
function chainOf(steps: readonly GraphNode[], edges: readonly GraphEdge[]): GraphNode[] | null {
    const byId = new Map(steps.map((step) => [step.id, step]));
    const between = edges.filter((edge) => byId.has(edge.from.node));
    const followed = new Set(between.map((edge) => edge.to.node));
    let at = steps.find((step) => !followed.has(step.id));
    const out: GraphNode[] = [];
    while (at && out.length < steps.length) {
        out.push(at);
        const id: string = at.id;
        at = byId.get(between.find((edge) => edge.from.node === id)?.to.node ?? "");
    }
    return out.length === steps.length ? out : null;
}

const plain = (node: GraphNode) =>
    node.enabled !== false &&
    node.retry === undefined &&
    (node.onError === undefined || node.onError === "stop");

/** One block's nodes and wires, or null when they say more than When/Only if/Do. */
function readBlock(
    members: readonly GraphNode[],
    edges: readonly GraphEdge[]
): SimpleAutomation | null {
    const triggers = members.filter((node) => SIMPLE_TRIGGERS.includes(node.type));
    const checks = members.filter((node) => node.type === nodes.CONDITION_NODE_TYPE);
    const steps = members.filter((node) => SIMPLE_STEPS.includes(node.type));
    if (checks.length > 1) return null;
    const check = checks[0] ?? null;
    const chain = chainOf(steps, edges);
    if (chain && sameEdges(wiring(triggers, check, chain, false), edges))
        return { triggers, check, steps: chain, parallel: false };
    if (sameEdges(wiring(triggers, check, steps, true), edges))
        return { triggers, check, steps, parallel: true };
    return null;
}

/** The graph's nodes grouped by what is wired together. */
function wired(graph: AutomationGraph, skip: ReadonlySet<string>): GraphNode[][] {
    const group = new Map(graph.nodes.map((node) => [node.id, node.id]));
    const root = (id: string): string => {
        const parent = group.get(id) ?? id;
        return parent === id ? id : root(parent);
    };
    for (const edge of graph.edges) group.set(root(edge.from.node), root(edge.to.node));
    const out = new Map<string, GraphNode[]>();
    for (const node of graph.nodes) {
        if (skip.has(node.id)) continue;
        const key = root(node.id);
        out.set(key, [...(out.get(key) ?? []), node]);
    }
    return [...out.values()];
}

export interface SimpleBlocks {
    readonly blocks: readonly SimpleAutomation[];
    /** What runs whatever happened, one step after another. */
    readonly finally: readonly GraphNode[];
}

export type SimpleReading =
    | { readonly read: SimpleBlocks; readonly blocker: null }
    | { readonly read: null; readonly blocker: string | null };

/** The graph as the simple builder reads it, or the node that says more than that. */
export function readBlocks(graph: AutomationGraph): SimpleReading {
    const refused = (node?: GraphNode): SimpleReading => ({
        read: null,
        blocker: node?.id ?? null
    });
    if (graph.when.kind !== "any") return refused();
    const odd = graph.nodes.find(
        (node) =>
            !plain(node) ||
            !(
                (SIMPLE_TRIGGERS.includes(node.type) && simpleTrigger(node)) ||
                (SIMPLE_STEPS.includes(node.type) && simpleStep(node)) ||
                (node.type === nodes.CONDITION_NODE_TYPE && simpleCheck(node))
            )
    );
    if (odd) return refused(odd);

    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const last: GraphNode[] = [];
    let at = graph.finally.entry ? byId.get(graph.finally.entry) : undefined;
    while (at && !last.includes(at)) {
        if (!SIMPLE_STEPS.includes(at.type)) return refused(at);
        last.push(at);
        const id: string = at.id;
        at = byId.get(graph.edges.find((edge) => edge.from.node === id)?.to.node ?? "");
    }
    const after = new Set(last.map((node) => node.id));
    const lane = graph.edges.filter((edge) => after.has(edge.from.node) || after.has(edge.to.node));
    const chained = last.slice(1).every((node, index) =>
        lane.some((edge) => edge.from.node === last[index]!.id && edge.to.node === node.id)
    );
    if (!chained || lane.length !== Math.max(0, last.length - 1)) return refused(last[0]);

    // Triggers with nothing to do yet share one card; so do steps nothing starts yet.
    const idle: GraphNode[] = [];
    const loose: GraphNode[] = [];
    const groups: GraphNode[][] = [];
    for (const members of wired(graph, after)) {
        if (members.every((node) => SIMPLE_TRIGGERS.includes(node.type))) idle.push(...members);
        else if (!members.some((node) => SIMPLE_TRIGGERS.includes(node.type)))
            loose.push(...members);
        else groups.push(members);
    }
    if (idle.length) groups.push(idle);
    if (loose.length) groups.push(loose);

    const blocks: SimpleAutomation[] = [];
    for (const members of groups) {
        const ids = new Set(members.map((node) => node.id));
        const block = readBlock(
            members,
            graph.edges.filter((edge) => ids.has(edge.from.node))
        );
        // A step two others lead into is the reason, when there is one.
        if (!block)
            return refused(
                members.find(
                    (node) =>
                        !SIMPLE_TRIGGERS.includes(node.type) &&
                        graph.edges.filter((edge) => edge.to.node === node.id).length > 1
                ) ?? members.find((node) => !SIMPLE_TRIGGERS.includes(node.type))
            );
        blocks.push(block);
    }
    if (!blocks.length) blocks.push({ triggers: [], check: null, steps: [], parallel: false });
    return { read: { blocks, finally: last }, blocker: null };
}

/** The graph with the builder's blocks put back; notes and settings stay. */
export function writeBlocks(graph: AutomationGraph, next: SimpleBlocks): AutomationGraph {
    const last = next.finally;
    return {
        ...graph,
        nodes: [
            ...next.blocks.flatMap((block) => [
                ...block.triggers,
                ...(block.check ? [block.check] : []),
                ...block.steps
            ]),
            ...last
        ],
        edges: [
            ...next.blocks.flatMap((block) =>
                wiring(block.triggers, block.check, block.steps, block.parallel)
            ),
            ...last.slice(1).map((node, index) => ({
                from: { node: last[index]!.id, port: "next" },
                to: { node: node.id }
            }))
        ],
        finally: { ...graph.finally, entry: last[0]?.id ?? null }
    };
}

/**
 * Nothing built yet: no nodes, or only the "Run by hand" trigger a new
 * automation starts with.
 */
export function isFresh(graph: AutomationGraph): boolean {
    return (
        graph.nodes.length === 0 ||
        (graph.nodes.length === 1 && graph.nodes[0]!.type === MANUAL_TYPE)
    );
}

/**
 * The devices kept level, when this is that: a change of any of them copied to
 * the rest. One trigger and one step over the same devices, however many.
 */
export function syncedDevices(simple: SimpleAutomation): string[] | null {
    const [trigger] = simple.triggers;
    const [step] = simple.steps;
    if (simple.triggers.length !== 1 || simple.steps.length !== 1 || simple.check) return null;
    if (trigger!.type !== nodes.triggerNodeType("change") || step!.type !== DEVICE_STEP_TYPE)
        return null;
    const watched = configOf(trigger!);
    if (configOf(step!).do !== auto.MIRROR) return null;
    if (watched.attribute !== "state" || watched.from || watched.to || watched.forMinutes)
        return null;
    const ids = devicesOf(watched);
    const acted = devicesOf(configOf(step!));
    return ids.length === acted.length && ids.every((id) => acted.includes(id)) ? ids : null;
}

export function newNode(
    type: string,
    config: Record<string, unknown>,
    id: string = auto.nodeIdOf()
): GraphNode {
    return { id, type, typeVersion: 1, config };
}

/** The sync starter over these devices; node ids are kept when it already is one. */
export function syncAutomation(
    placeId: string,
    ids: readonly string[],
    was?: SimpleAutomation
): SimpleAutomation {
    const trigger =
        was?.triggers[0] ??
        newNode(nodes.triggerNodeType("change"), {
            placeId,
            kind: "change",
            attribute: "state",
            from: "",
            to: ""
        });
    const step =
        was?.steps[0] ?? newNode(DEVICE_STEP_TYPE, { placeId, kind: "device", do: auto.MIRROR });
    return {
        triggers: [{ ...trigger, config: withDevices(configOf(trigger), ids) }],
        check: null,
        steps: [{ ...step, config: withDevices(configOf(step), ids) }],
        parallel: false
    };
}
