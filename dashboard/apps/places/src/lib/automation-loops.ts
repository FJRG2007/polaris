/**
 * Which automations would keep setting each other off, found from what they say
 * rather than from watching them run.
 *
 * A rule's steps change things (a light goes off, a lock locks); another rule's
 * triggers listen for exactly such changes. Follow the steps of one into the
 * triggers of the next and a ring can close: the porch light going off turns the
 * hall light on, and the hall light going on turns the porch light off.
 *
 * Not every ring is a loop. "When the lamp goes on, turn the lamp on" asks for
 * what is already so, and the second round changes nothing - so a ring only
 * counts when somewhere on it a device is sent both ways (on in one rule, off in
 * another, or a toggle), or when automations start each other outright with a
 * "run" step, which never settles at all.
 *
 * Conditions are not weighed, so a ring that a condition would break is still
 * named: it is a warning, never a refusal. A "keep these the same" automation is
 * left out on purpose - it only repeats a state and so cannot ring.
 *
 * Pure, so the editor, the save and the tests read it the same way.
 */

import { automationGraphSchema } from "@polaris/core";
import * as auto from "./automation-kinds";
import * as nodes from "./automation-nodes";

/** One automation as this reads it: just what its triggers listen to and its
 *  steps do. */
export interface LoopRule {
    readonly id: string;
    readonly name: string;
    readonly definition: Pick<auto.AutomationDefinition, "triggers" | "actions">;
}

/** One thing that happens to a device: its state becomes a value. */
interface Event {
    readonly deviceId: string;
    readonly attribute: auto.AutomationAttribute;
    readonly value: string;
}

/** What a step leaves a device as, by action. A setting nobody can listen for
 *  leaves nothing. */
const RESULT: Readonly<Record<string, string>> = {
    "turn-on": "on",
    "turn-off": "off",
    lock: "locked",
    unlock: "unlocked",
    unlatch: "unlatched"
};

function same(a: string, b: string): boolean {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** What a rule's steps do to devices, and the automations they start. */
function effects(rule: LoopRule): { events: Event[]; runs: string[] } {
    const events: Event[] = [];
    const runs: string[] = [];
    for (const step of rule.definition.actions) {
        if (step.kind === "run") runs.push(step.automationId);
        if (step.kind !== "device") continue;
        for (const deviceId of auto.deviceTargets(step)) {
            if (step.do === auto.TOGGLE) {
                events.push({ deviceId, attribute: "state", value: "on" });
                events.push({ deviceId, attribute: "state", value: "off" });
            } else if (step.do === "set-mode" && step.setting?.action === "set-mode") {
                events.push({ deviceId, attribute: "mode", value: step.setting.mode });
            } else if (step.do in RESULT) {
                events.push({ deviceId, attribute: "state", value: RESULT[step.do]! });
            }
        }
    }
    return { events, runs };
}

/** Whether a trigger of this rule listens for the event. */
function listensTo(rule: LoopRule, event: Event): boolean {
    return rule.definition.triggers.some((trigger) => {
        if (trigger.kind !== "change" && trigger.kind !== "stays") return false;
        if (trigger.attribute !== event.attribute) return false;
        if (!auto.deviceTargets(trigger).includes(event.deviceId)) return false;
        if (trigger.kind === "stays") return same(trigger.is, event.value);
        // It cannot have come from where it now is.
        if (trigger.from && same(trigger.from, event.value)) return false;
        return trigger.to === "" || same(trigger.to, event.value);
    });
}

interface Edge {
    readonly to: string;
    /** The events that carry it, or null for one automation starting the other. */
    readonly events: readonly Event[] | null;
}

function graphOf(rules: readonly LoopRule[]): Map<string, Edge[]> {
    const effect = new Map(rules.map((rule) => [rule.id, effects(rule)]));
    const edges = new Map<string, Edge[]>();
    for (const from of rules) {
        const out: Edge[] = [];
        const made = effect.get(from.id)!;
        for (const to of rules) {
            const carried = made.events.filter((event) => listensTo(to, event));
            if (carried.length > 0) out.push({ to: to.id, events: carried });
            if (made.runs.includes(to.id)) out.push({ to: to.id, events: null });
        }
        edges.set(from.id, out);
    }
    return edges;
}

/** The strongly connected groups of a graph: rules that can each reach the
 *  others. Iterative, so a long chain is not a stack overflow. */
function groupsOf(ids: readonly string[], edges: ReadonlyMap<string, readonly Edge[]>): string[][] {
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const groups: string[][] = [];
    let counter = 0;
    for (const root of ids) {
        if (index.has(root)) continue;
        const work: { id: string; next: number }[] = [{ id: root, next: 0 }];
        index.set(root, counter);
        low.set(root, counter);
        counter += 1;
        stack.push(root);
        onStack.add(root);
        while (work.length > 0) {
            const frame = work[work.length - 1]!;
            const out = edges.get(frame.id) ?? [];
            if (frame.next < out.length) {
                const to = out[frame.next]!.to;
                frame.next += 1;
                if (!index.has(to)) {
                    index.set(to, counter);
                    low.set(to, counter);
                    counter += 1;
                    stack.push(to);
                    onStack.add(to);
                    work.push({ id: to, next: 0 });
                } else if (onStack.has(to)) {
                    low.set(frame.id, Math.min(low.get(frame.id)!, index.get(to)!));
                }
                continue;
            }
            work.pop();
            const parent = work[work.length - 1];
            if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
            if (low.get(frame.id) === index.get(frame.id)) {
                const group: string[] = [];
                let at: string;
                do {
                    at = stack.pop()!;
                    onStack.delete(at);
                    group.push(at);
                } while (at !== frame.id);
                groups.push(group);
            }
        }
    }
    return groups;
}

/** A ring of automations that would keep setting each other off. */
export interface Ring {
    /** Every automation in it, in the order they were given. */
    readonly ids: readonly string[];
    readonly names: readonly string[];
}

/**
 * Every ring among these automations. A mirror is not looked at, and neither is
 * a rule with nothing to carry it round.
 */
export function rings(rules: readonly LoopRule[]): Ring[] {
    const ordinary = rules.filter((rule) => !auto.isMirror(rule.definition));
    const edges = graphOf(ordinary);
    const found: Ring[] = [];
    for (const group of groupsOf(
        ordinary.map((rule) => rule.id),
        edges
    )) {
        const inside = new Set(group);
        const carried: Edge[] = group.flatMap((id) =>
            (edges.get(id) ?? []).filter((edge) => inside.has(edge.to))
        );
        // A lone rule is a ring only if it listens to itself.
        if (group.length === 1 && carried.length === 0) continue;
        const starts = carried.some((edge) => edge.events === null);
        const sentBothWays = (() => {
            const seen = new Map<string, Set<string>>();
            for (const edge of carried)
                for (const event of edge.events ?? []) {
                    const key = `${event.deviceId}|${event.attribute}`;
                    seen.set(key, (seen.get(key) ?? new Set()).add(event.value.toLowerCase()));
                }
            return [...seen.values()].some((values) => values.size > 1);
        })();
        if (!starts && !sentBothWays) continue;
        const members = rules.filter((rule) => inside.has(rule.id));
        found.push({
            ids: members.map((rule) => rule.id),
            names: members.map((rule) => rule.name)
        });
    }
    return found;
}

/** The ring, if any, that this automation is part of: what a save warns about.
 *  `others` are the saved automations beside it. */
export function ringWith(candidate: LoopRule, others: readonly LoopRule[]): Ring | null {
    const rest = others.filter((rule) => rule.id !== candidate.id);
    return rings([candidate, ...rest]).find((ring) => ring.ids.includes(candidate.id)) ?? null;
}

/** A central graph as a rule: the Places triggers and device steps it holds, and
 *  the automations it starts. A switched-off node says nothing. */
export function ruleOfGraph(id: string, name: string, graph: unknown): LoopRule | null {
    const parsed = automationGraphSchema.safeParse(graph);
    if (!parsed.success) return null;
    const triggers: auto.Trigger[] = [];
    const actions: auto.Step[] = [];
    for (const node of parsed.data.nodes) {
        if (node.enabled === false) continue;
        if (node.type.startsWith(`${nodes.NODE_APP}.trigger.`)) {
            const trigger = nodes.triggerOfNode(node.id, node.config);
            if (trigger) triggers.push(trigger);
        } else if (node.type.startsWith(`${nodes.NODE_APP}.action.`)) {
            const step = nodes.stepOfNode(node.id, node.config);
            if (step && step.kind === "device") actions.push(step);
        } else if (node.type === "core.run") {
            const target = (node.config as { automationId?: unknown } | null)?.automationId;
            if (typeof target === "string")
                actions.push({ id: node.id, kind: "run", automationId: target });
        }
    }
    return { id, name, definition: { triggers, actions } };
}
