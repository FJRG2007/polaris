"use client";

/**
 * What the run screens share: a read that shows what it held last while it asks
 * again, and stops asking when there is nothing left to change or the tab is
 * hidden; and how a run, job or step state looks.
 */

import type { NamespaceKey } from "@/lib/i18n/types";
import { stateOf, type State } from "./state";
import { Badge, cn, pollWhileVisible } from "@polaris/ui";
import type { Problem, Read } from "@/lib/runners/actions-api";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { writeSnapshot } from "@/lib/snapshot-cache";
import { useKeptSnapshot } from "@/components/use-live-resource";
import { Ban, Check, CircleDashed, CircleSlash, Clock, Loader2, X } from "lucide-react";

const MAX_KEPT = 60;
const kept = new Map<string, unknown>();

/** What the reads hold now, the newest first. */
/** Lists and runs also outlive a reload of the tab; logs and the like are too
 *  big to store and stay in memory. */
const STORED = /^(runs|run|workflows):/;
const STORED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const keptReads = (): unknown[] => [...kept.values()].reverse();

export interface Live<T> {
    data: T | null;
    problem: Problem | null;
    refresh: () => void;
}

/**
 * Read `load` under `key`, again every `every(data)` milliseconds while the tab
 * is on screen. A null interval stops: a finished run does not change.
 */
export function useLive<T>(
    key: string,
    load: (signal: AbortSignal) => Promise<Read<T>>,
    every: (data: T | null) => number | null
): Live<T> {
    const [state, setState] = useState<{ key: string; data: T | null; problem: Problem | null }>(() => ({
        key,
        data: (kept.get(key) as T) ?? null,
        problem: null
    }));
    const loader = useRef(load);
    loader.current = load;
    const [tick, setTick] = useState(0);
    const current = state.key === key ? state : { key, data: (kept.get(key) as T) ?? null, problem: null };
    const interval = every(current.data);

    useKeptSnapshot<T>(`runners.live.${key}`, STORED_MAX_AGE_MS, (stored) => {
        if (kept.has(key)) return;
        kept.set(key, stored.value);
        setState({ key, data: stored.value, problem: null });
    });

    useEffect(() => {
        const controller = new AbortController();
        let busy = false;
        const ask = () => {
            if (busy) return;
            busy = true;
            loader
                .current(controller.signal)
                .then((answer) => {
                    if (controller.signal.aborted) return;
                    if (answer.data !== undefined) {
                        kept.delete(key);
                        kept.set(key, answer.data);
                        if (STORED.test(key)) writeSnapshot(`runners.live.${key}`, answer.data);
                        if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
                    }
                    setState({ key, data: answer.data ?? (kept.get(key) as T) ?? null, problem: answer.problem ?? null });
                })
                .catch(() => {
                    if (!controller.signal.aborted) {
                        setState({ key, data: (kept.get(key) as T) ?? null, problem: "github" });
                    }
                })
                .finally(() => {
                    busy = false;
                });
        };
        ask();
        const stop = interval === null ? null : pollWhileVisible(ask, interval);
        return () => {
            controller.abort();
            stop?.();
        };
    }, [key, interval, tick]);

    const refresh = useCallback(() => setTick((value) => value + 1), []);
    return { data: current.data, problem: current.problem, refresh };
}

export function ProblemNote({ problem }: { problem: Problem | null }) {
    const t = useTranslations("runners");
    if (!problem) return null;
    return (
        <p role="status" className="rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs">
            {t(`view.problems.${problem}` as NamespaceKey<"runners">)}
        </p>
    );
}

export { stateOf, type State };

const LOOK: Record<State, { icon: typeof Check; tone: string }> = {
    queued: { icon: Clock, tone: "text-warning" },
    running: { icon: Loader2, tone: "text-primary motion-safe:animate-spin" },
    success: { icon: Check, tone: "text-success" },
    failure: { icon: X, tone: "text-danger" },
    canceled: { icon: Ban, tone: "text-muted-foreground" },
    skipped: { icon: CircleSlash, tone: "text-muted-foreground" },
    neutral: { icon: CircleDashed, tone: "text-muted-foreground" }
};

export function StateIcon({ state }: { state: State }) {
    const t = useTranslations("runners");
    const { icon: Icon, tone } = LOOK[state];
    const label = t(`view.state.${state}` as NamespaceKey<"runners">);
    return (
        <span role="img" aria-label={label} title={label} className="inline-flex shrink-0">
            <Icon aria-hidden className={cn("size-4", tone)} />
        </span>
    );
}

export function StateBadge({ state }: { state: State }) {
    const t = useTranslations("runners");
    return (
        <Badge variant={state === "failure" ? "danger" : state === "running" ? "primary" : "neutral"}>
            {t(`view.state.${state}` as NamespaceKey<"runners">)}
        </Badge>
    );
}

/** How long between two instants, or to now while there is no second one. */
export function elapsed(from: string | null, to: string | null): string {
    if (!from) return "";
    const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const LINK = "underline underline-offset-2 hover:text-foreground";

/** The commit, branch or pull request and person behind a run, each a link. */
export function RefLinks({
    repo,
    sha,
    branch,
    pullRequest,
    actor
}: {
    repo: string;
    sha: string | null;
    branch?: string | null;
    pullRequest?: number | null;
    actor?: string | null;
}) {
    const base = `https://github.com/${repo}`;
    const out = (href: string, label: string, mono = false) => (
        <a
            key={href}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            title={label}
            className={cn(LINK, "max-w-56 truncate", mono && "font-mono")}
        >
            {label}
        </a>
    );
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
            {pullRequest ? out(`${base}/pull/${pullRequest}`, `#${pullRequest}`) : null}
            {branch ? out(`${base}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`, branch) : null}
            {sha ? out(`${base}/commit/${encodeURIComponent(sha)}`, sha.slice(0, 7), true) : null}
            {actor ? out(`https://github.com/${encodeURIComponent(actor)}`, actor) : null}
        </span>
    );
}
