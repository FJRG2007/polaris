/**
 * Where a deploy is, as a row of steps.
 *
 * Read from what the deploy has already written: the deployment's status, and
 * the `==> <step>...` / `==> <step>: 12.3s` lines the runtime prints around each
 * phase (`timer()` in the compose runtime). Nothing new is recorded for it, so a
 * deploy from before this existed still draws - from its status alone.
 *
 * Pure and dependency-free, so the log route can answer with the steps instead
 * of a whole log, and the same answer is drawn from a log already on screen.
 */

import { UNSUCCESSFUL_DEPLOY_STATUSES } from "./failure-reason";

export type DeployStepId = "queued" | "source" | "build" | "keep" | "start" | "check" | "live";
export type DeployStepState = "done" | "current" | "failed" | "pending" | "skipped" | "warning";

export interface DeployStep {
    readonly id: DeployStepId;
    readonly label: string;
    readonly state: DeployStepState;
    /** How long it took, when the log says. */
    readonly seconds?: number;
}

interface Marker {
    started: boolean;
    ended: boolean;
    seconds?: number;
}

/** What a step's closing line carries when it gave up rather than finished. */
const GAVE_UP = "it did not, ";

function marker(log: string, label: RegExp): Marker {
    const start = new RegExp(`^==> ${label.source}\\.\\.\\.`, "m");
    const end = new RegExp(`^==> ${label.source}: (?:[^\\n]*, )?([0-9.]+)s`, "m");
    const finished = end.exec(log);
    return {
        started: start.test(log) || finished !== null,
        ended: finished !== null && !finished[0].includes(GAVE_UP),
        ...(finished ? { seconds: Number(finished[1]) } : {})
    };
}

/** The steps of one deployment, in order, each with where it stands. */
export function deploySteps(status: string, log: string): DeployStep[] {
    const rollback = /Rolling back to the kept image/.test(log);
    // An image reference has dots and colons of its own (`ghcr.io/o/app:1.2`),
    // so it is matched lazily up to the step's own `...` or `: `.
    const pull = marker(log, /Pulling \S+?/);
    const fetch = marker(log, /Fetching the source/);
    const build = marker(log, /Building the image/);
    const start = marker(log, /Starting the containers/);
    const check = marker(log, /Waiting for it to come up/);
    const kept = /Kept this release as /.test(log);
    const notKept = /could not be kept for an instant rollback/.test(log);

    const source: Marker = rollback ? { started: true, ended: true } : fetch.started ? fetch : pull;
    const keep: Marker = rollback
        ? { started: true, ended: true }
        : { started: kept || notKept, ended: kept || notKept };

    const rows: Array<{
        id: DeployStepId;
        label: string;
        mark: Marker;
        skip: boolean;
        warn?: boolean;
    }> = [
        {
            id: "queued",
            label: "Queued", // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
            mark: { started: status !== "queued", ended: status !== "queued" },
            skip: false
        },
        {
            id: "source",
            label: rollback
                ? "Kept image" // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
                : fetch.started
                  ? "Clone" // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
                  : pull.started
                    ? "Pull" // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
                    : "Source", // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
            mark: source,
            skip: false
        },
        // An image source and a rollback have nothing to build.
        {
            id: "build",
            label: "Build", // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
            mark: build,
            skip: rollback || (pull.started && !fetch.started)
        },
        // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
        { id: "keep", label: "Keep", mark: keep, skip: false, warn: notKept && !rollback },
        // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
        { id: "start", label: "Start", mark: start, skip: false },
        // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
        { id: "check", label: "Check", mark: check, skip: false },
        {
            id: "live",
            label: "Live", // i18n-ignore said in the reader's words by the deploy stepper (stepLabel)
            mark: { started: status === "running", ended: status === "running" },
            skip: false
        }
    ];

    // A deploy with no step lines at all - the swarm runtime, or one from before
    // they were written - is drawn from its status.
    const anyMarker = source.started || build.started || keep.started || start.started;
    const running = status === "running" || status === "stopped" || status === "removed";
    const failed = UNSUCCESSFUL_DEPLOY_STATUSES.includes(status);

    const steps: DeployStep[] = [];
    // The furthest step the log reached, which is where a failure happened.
    const reached = rows.reduce((furthest, row, index) => (row.mark.started ? index : furthest), 0);
    let current = -1;
    if (!running && !failed) {
        const open = rows.findIndex((row) => row.mark.started && !row.mark.ended && !row.skip);
        current = open >= 0 ? open : rows.findIndex((row) => !row.mark.started && !row.skip);
    }

    rows.forEach((row, index) => {
        const seconds = row.mark.seconds;
        let state: DeployStepState;
        if (row.skip) state = "skipped";
        else if (running)
            state = row.mark.started || !anyMarker || row.id === "live" ? "done" : "skipped";
        else if (failed) {
            if (row.id === "queued") state = "done";
            else if (index < reached || (index === reached && row.mark.ended)) state = "done";
            else if (index === reached || (reached === 0 && index === 1)) state = "failed";
            else state = "pending";
        } else if (index === current) state = "current";
        else if (row.mark.ended || (current >= 0 && index < current)) state = "done";
        else state = "pending";
        if (state === "done" && row.warn) state = "warning";
        steps.push({
            id: row.id,
            label: row.label,
            state,
            ...(seconds !== undefined ? { seconds } : {})
        });
    });

    // A failure whose last step had finished (it failed between steps) lands on
    // the step after it, which is the one that did not happen.
    if (failed && !steps.some((step) => step.state === "failed")) {
        const next = steps.findIndex((step) => step.state === "pending");
        if (next >= 0) steps[next] = { ...steps[next]!, state: "failed" };
    }
    return steps;
}

/** How long the timed steps took together, or null when none was timed. */
export function deploySeconds(steps: readonly DeployStep[]): number | null {
    const timed = steps.filter((step) => step.seconds !== undefined);
    return timed.length > 0
        ? timed.reduce((total, step) => total + (step.seconds ?? 0), 0)
        : null;
}

/** The line each step opens with. Everything after it is that step's, up to the next. */
const OPENING: ReadonlyArray<readonly [DeployStepId, RegExp]> = [
    ["source", /^==> (?:Fetching the source|Pulling \S+?)\.\.\.$/],
    ["source", /^Rolling back to the kept image/],
    ["build", /^==> Building the image\.\.\.$/],
    ["keep", /^Kept this release as |could not be kept for an instant rollback/],
    ["start", /^==> Starting the containers\.\.\.$/],
    ["check", /^==> Waiting for it to come up\.\.\.$/]
];

/** What the check closes with once it passed; what follows is the change-over. */
const CHECKED = /^==> Waiting for it to come up: (?!it did not, )/;

/** The part of a log each step wrote. A step that wrote nothing is not in it. */
export function deployStepLogs(log: string): ReadonlyMap<DeployStepId, string> {
    const parts = new Map<DeployStepId, string[]>();
    let current: DeployStepId = "queued";
    for (const line of log.split("\n")) {
        const text = line.trimEnd();
        current = OPENING.find(([, opening]) => opening.test(text))?.[0] ?? current;
        const lines = parts.get(current) ?? [];
        lines.push(line);
        parts.set(current, lines);
        if (CHECKED.test(text)) current = "live";
    }
    return new Map(
        [...parts]
            .map(([id, lines]) => [id, lines.join("\n")] as const)
            .filter(([, text]) => text.trim() !== "")
    );
}
