/**
 * Example data for each core trigger, in the shape a real firing gives it
 * (`trigger.<field>` in a reference): what "Run test" starts with when the
 * automation has neither a pinned sample nor a real firing to reuse. Fixture
 * values only - nothing here is read from anywhere.
 */

import * as core from "@polaris/core";
import type { TriggerSample } from "../types";

const AT = "2026-01-15T08:00:00.000Z";
const ID = "00000000-0000-4000-8000-000000000001";

/** One value per payload field name an event of Polaris's own carries. */
const EVENT_FIELDS: Readonly<Record<string, unknown>> = {
    deploymentId: ID,
    deployableType: "service",
    deployableId: ID,
    name: "Example",
    commitSha: "0123456789abcdef0123456789abcdef01234567",
    trigger: "push",
    error: null,
    taskId: ID,
    spaceId: ID,
    listId: ID,
    actorId: ID,
    messageId: ID,
    channelId: ID,
    authorId: ID,
    body: "Example text",
    threadId: null,
    accountId: ID,
    mailbox: "inbox@example.com",
    from: "sender@example.com",
    fromName: "Example Sender",
    subject: "Example subject",
    snippet: "Example text",
    connectionId: ID,
    path: "/Example/report.pdf",
    size: 1024,
    uploaderId: ID,
    repoId: ID,
    repo: "example/repo",
    number: 1,
    pullRequest: true,
    title: "Example title",
    actor: "example",
    labels: [],
    branch: "main"
};

/** An event's data: its name and one value for each field it is known to carry. */
export function eventSample(name: string): Record<string, unknown> {
    if (name === core.AUTOMATION_FINISHED_EVENT)
        return {
            kind: "event",
            at: AT,
            name,
            payload: {
                automationId: ID,
                automationName: "Example",
                runId: ID,
                outcome: "succeeded",
                error: null
            }
        };
    const payload: Record<string, unknown> = {};
    for (const field of core.appEventFields(name)) payload[field] = EVENT_FIELDS[field] ?? "";
    return { kind: "event", at: AT, name, payload };
}

export const TRIGGER_SAMPLES: Readonly<Record<string, TriggerSample>> = {
    "core.manual": { kind: "manual", at: AT, by: ID },
    "core.schedule": { kind: "schedule", at: AT },
    "core.webhook": {
        kind: "webhook",
        at: AT,
        method: "POST",
        query: {},
        headers: { "content-type": "application/json" },
        body: { name: "Ada Lovelace", email: "ada@example.com" }
    },
    "core.called": { kind: "call", at: AT, inputs: {}, callerRunId: ID },
    "core.onEvent": (config) => {
        const name = (config as { name?: unknown } | null)?.name;
        return eventSample(typeof name === "string" ? name : "");
    },
    "core.failed": {
        kind: "failed",
        at: AT,
        automationId: ID,
        automationName: "Example",
        runId: ID,
        status: "failed",
        error: "stepFailed"
    },
    /**
     * What `announceConnectivity` hands a run (lib/connectivity/line-events.ts):
     * the line's event as `lib/connectivity/line-samples.ts` shapes it, which
     * one by the trigger's own setting; "up" also carries its duration in words.
     */
    "core.connectivity": (config) => {
        const event = (config as { event?: unknown } | null)?.event;
        const since = "2026-01-15T07:55:00.000Z";
        if (event === "up")
            return {
                event,
                kind: "line",
                since,
                at: AT,
                durationSeconds: 300,
                duration: "5 minutes"
            };
        if (event === "ipChanged")
            return { event, previous: "203.0.113.10", current: "203.0.113.11", at: AT };
        if (event === "unreachable") return { event, publicIp: "203.0.113.10", at: AT };
        return { event: "down", kind: "line", since };
    },
    /** What `alertCause` hands a run (lib/alerts/addresses.ts), as an alert of the plain JSON shape. */
    "core.alertIn": {
        at: AT,
        title: "Example alert",
        message: "Example text",
        markdown: false,
        priority: 3,
        tags: "",
        click: "",
        actions: [],
        dedupKey: "",
        source: "json"
    },
    "core.threshold": (config) => {
        const set = (config ?? {}) as Record<string, unknown>;
        return {
            kind: "threshold",
            at: AT,
            state: "crossed",
            value: typeof set.value === "number" ? set.value + 1 : 1,
            threshold: set.value ?? 0,
            comparator: set.comparator ?? "above",
            source: set.source ?? "",
            subjectId: set.subjectId ?? null,
            episodeId: null,
            startedAt: AT,
            durationSeconds: 0,
            peak: typeof set.value === "number" ? set.value + 1 : 1
        };
    }
};
