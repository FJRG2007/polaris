"use client";

/**
 * A Code turn's work between two messages, as the Claude Code app draws it:
 * no fold around the turn, one line per group of steps, the line the agent's
 * own notes (an account switch, a stop) said between them, and - while the
 * agent thinks between steps - a line that says so. A step waiting on the
 * person's permission says so on its line; a subagent's step reads the
 * subagent's live line from the session's subagent tree.
 */

import { Reasoning } from "@/components/polar/elements/reasoning";
import { useMemo } from "react";
import type { PolarCodeEntry, PolarCodeSubagent } from "@/lib/polar/code";
import * as display from "@/lib/polar/action-display";
import { readImagePaths } from "@/lib/polar/read-images";
import { ReadImages } from "@/components/polar/actions/read-images";
import { MASK_MARK, maskEntries } from "@/lib/polar/secret-mask";
import { useReveal } from "@/components/polar/secret-reveal";
import { toolLine } from "@/lib/polar/step-words";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ActionGroupView, ActionTimeline, type TimelineItem } from "@/components/polar/actions/action-group";
import type { TaskProgress } from "@/components/polar/actions/action-effects";
import { ThinkingOrb } from "@/components/polar/motion/thinking-orb";
import { Shimmer } from "@/components/polar/elements/shimmer";
import { BusyVerb } from "@/components/polar/elements/busy-verb";

/** The most steps whose reading is kept between polls; the oldest go. */
const CACHE_MOST = 5_000;
const cache = new Map<string, display.ActionStep>();

/**
 * A stored step as the display reads it, kept between the thread's polls:
 * a step that did not change is the same object, so its row is not drawn
 * again and its JSON is not parsed again.
 */
function cachedAction(entry: PolarCodeEntry, id: string): display.ActionStep {
    const step = entry.step!;
    const key = `${id}|${step.state}|${step.output.length}|${step.ms ?? ""}|${step.input.length}|${step.name}|${step.input.includes(MASK_MARK) || step.output.includes(MASK_MARK)}`;
    const found = cache.get(key);
    if (found) return found;
    const made = display.actionFromCode(step, id, entry.at);
    cache.set(key, made);
    if (cache.size > CACHE_MOST) cache.delete(cache.keys().next().value!);
    return made;
}

type Piece =
    | { readonly kind: "steps"; readonly steps: display.ActionStep[] }
    | { readonly kind: "line"; readonly entry: PolarCodeEntry; readonly key: string };

export function CodeActions({
    entries: rawEntries,
    detailed,
    thinking,
    waitingOn,
    subagents,
    canReveal = false,
    sessionId = null
}: {
    entries: readonly PolarCodeEntry[];
    /** The person's "detailed" view: every group and step open. */
    detailed: boolean;
    /** The agent is mid-turn and no step of this block is running. */
    thinking: boolean;
    /** The tool the agent is asking permission for, while it asks. */
    waitingOn: string | null;
    subagents: readonly PolarCodeSubagent[];
    /** Whoever started the session may see what is masked. */
    canReveal?: boolean;
    /** Set while the session's files can be read, for the pictures it read. */
    sessionId?: string | null;
}) {
    const t = useTranslations("polar");
    const masked = useMemo(() => maskEntries(rawEntries), [rawEntries]);
    const { value: entries, toggle } = useReveal(rawEntries, masked, canReveal);
    const pieces = useMemo(() => {
        const found: Piece[] = [];
        entries.forEach((entry, index) => {
            const id = entry.id || `${entry.at}-${index}`;
            if (!entry.step) {
                found.push({ kind: "line", entry, key: id });
                return;
            }
            let action = cachedAction(entry, id);
            // The call the agent is asking about is waiting on the person.
            if (waitingOn !== null && action.state === "running" && action.name === waitingOn) {
                action = { ...action, state: "waiting" };
            }
            const last = found.at(-1);
            if (last?.kind === "steps") last.steps.push(action);
            else found.push({ kind: "steps", steps: [action] });
        });
        return found;
    }, [entries, waitingOn]);

    // Each launch read against the subagent it started, by its task's words
    // and in the order they were launched.
    const progressOf = useMemo(() => {
        const byTask = new Map<string, PolarCodeSubagent[]>();
        for (const node of subagents) {
            const queue = byTask.get(node.description) ?? [];
            queue.push(node);
            byTask.set(node.description, queue);
        }
        const matched = new Map<string, TaskProgress>();
        for (const piece of pieces) {
            if (piece.kind !== "steps") continue;
            for (const step of piece.steps) {
                if (step.family !== "task" || !step.description) continue;
                const node = byTask.get(step.description)?.shift();
                if (!node) continue;
                const last = node.steps.at(-1);
                matched.set(step.id, {
                    status: t(`subagents.status.${node.status}`),
                    line: last ? toolLine(t, last.tool, last.status) : null,
                    startedAt: node.startedAt,
                    endedAt: node.status === "running" ? null : (node.endedAt ?? node.startedAt)
                });
            }
        }
        return (step: display.ActionStep) => matched.get(step.id) ?? null;
    }, [pieces, subagents, t]);

    const items = useMemo<TimelineItem[]>(() => {
        const list: TimelineItem[] = [];
        for (const piece of pieces) {
            if (piece.kind === "line") {
                const { entry } = piece;
                if (entry.type === "thinking") {
                    list.push({
                        key: `line:${piece.key}`,
                        steps: 0,
                        render: () => <Reasoning isStreaming={false} text={entry.text} />
                    });
                    continue;
                }
                list.push({
                    key: `line:${piece.key}`,
                    steps: 0,
                    render: () => (
                        <p className="flex min-w-0 gap-1.5 px-1 text-xs text-muted-foreground">
                            <span className="shrink-0 font-medium">{entry.text}</span>
                            {entry.detail ? (
                                <span className="min-w-0 truncate" title={entry.detail}>
                                    {entry.detail}
                                </span>
                            ) : null}
                        </p>
                    )
                });
                continue;
            }
            for (const group of display.actionGroups(piece.steps)) {
                const tasks = group.family === "task";
                const pictures = readImagePaths(group.steps);
                list.push({
                    key: `group:${group.id}`,
                    steps: group.steps.length,
                    render: () => (
                        <>
                            <ActionGroupView
                                group={group}
                                defaultOpen={detailed}
                                progressOf={tasks ? progressOf : undefined}
                            />
                            {sessionId && pictures.length > 0 ? (
                                <ReadImages sessionId={sessionId} paths={pictures} />
                            ) : null}
                        </>
                    )
                });
            }
        }
        return list;
    }, [pieces, detailed, progressOf, sessionId]);

    return (
        <div className="flex min-w-0 flex-col gap-0.5">
            <ActionTimeline items={items} />
            {toggle}
            {thinking ? (
                <div className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground" role="status">
                    <ThinkingOrb state="solving" size={20} decorative />
                    <Shimmer>
                        <BusyVerb />
                    </Shimmer>
                </div>
            ) : null}
        </div>
    );
}
