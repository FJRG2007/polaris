import { describe, expect, it } from "vitest";
import {
    codeReviewIssues,
    SILENT_AFTER_MS,
    type HealthFacts,
    type HealthRun
} from "@/lib/code-review/health";
import {
    SECURITY_CRON,
    SECURITY_PROMPT,
    cadenceOfCron,
    choiceOf,
    isSecurityPrompt
} from "@/lib/code-review/security-cadence";

const now = new Date("2026-12-15T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const DAY = 24 * 3_600_000;
const run = (over: Partial<HealthRun> = {}): HealthRun => ({
    state: "failed",
    failureKind: "provider-billing",
    createdAt: ago(DAY),
    model: "provider/model",
    ...over
});
const facts = (over: Partial<HealthFacts> = {}): HealthFacts => ({
    now,
    enabledRepos: 1,
    enabledSince: ago(30 * DAY),
    lastEventAt: ago(1000),
    webhook: null,
    pause: null,
    runs: [],
    hasModel: true,
    ...over
});
const kinds = (over?: Partial<HealthFacts>) =>
    codeReviewIssues(facts(over)).map((issue) => issue.kind);

describe("what is wrong with code review", () => {
    it("says nothing when it is healthy, or when no repository is on", () => {
        expect(kinds()).toEqual([]);
        expect(kinds({ enabledRepos: 0, lastEventAt: null, hasModel: false })).toEqual([]);
    });

    it("names a missing model and a pause", () => {
        const pause = { reason: "credits" as const, since: ago(DAY).toISOString() };
        expect(kinds({ hasModel: false, pause })).toEqual(["no-model", "paused"]);
    });

    it("is silent only after a repository has had time to hear something", () => {
        expect(kinds({ lastEventAt: null, enabledSince: ago(DAY) })).toEqual([]);
        expect(kinds({ lastEventAt: null })).toEqual(["silent"]);
        expect(kinds({ lastEventAt: ago(SILENT_AFTER_MS + 1) })).toEqual(["silent"]);
        expect(kinds({ lastEventAt: ago(SILENT_AFTER_MS - 1000) })).toEqual([]);
    });

    it("blames the webhook address before the silence it causes", () => {
        const webhook = {
            url: "https://old.example/hook",
            expectedUrl: "https://new.example/hook",
            recent: []
        };
        expect(codeReviewIssues(facts({ lastEventAt: null, webhook }))).toEqual([
            {
                kind: "webhook-url",
                current: "https://old.example/hook",
                expected: "https://new.example/hook"
            }
        ]);
    });

    it("reports a failing delivery when the address is right", () => {
        const webhook = {
            url: "https://new.example/hook",
            expectedUrl: "https://new.example/hook",
            recent: [{ at: ago(1000).toISOString(), statusCode: 502, ok: false }]
        };
        expect(codeReviewIssues(facts({ webhook }))[0]).toMatchObject({
            kind: "webhook-failing",
            statusCode: 502
        });
        const healthy = {
            ...webhook,
            recent: [{ ...webhook.recent[0], ok: true, statusCode: 200 }]
        };
        expect(kinds({ webhook: healthy })).toEqual([]);
    });

    it("blames the provider when the latest runs ran out of credit, and otherwise says they fail", () => {
        expect(codeReviewIssues(facts({ runs: [run(), run()] }))).toEqual([
            { kind: "provider-credit", model: "provider/model" }
        ]);
        expect(kinds({ runs: [run({ failureKind: "timeout" }), run()] })).toEqual(["runs-failing"]);
        expect(kinds({ runs: [run({ state: "succeeded", failureKind: null }), run()] })).toEqual(
            []
        );
        expect(kinds({ runs: [run()] })).toEqual([]);
    });
});

describe("security analysis cadence", () => {
    it("recognizes only the schedules it wrote", () => {
        expect(cadenceOfCron(SECURITY_CRON.weekly)).toBe("weekly");
        expect(cadenceOfCron(" 0 3 * * * ")).toBe("daily");
        expect(cadenceOfCron("*/5 * * * *")).toBeNull();
        expect(isSecurityPrompt(SECURITY_PROMPT)).toBe(true);
        expect(isSecurityPrompt("Review the docs")).toBe(false);
    });

    it("reads a schedule as a choice", () => {
        expect(choiceOf(null)).toBe("off");
        expect(choiceOf({ schedule: SECURITY_CRON.monthly, enabled: false })).toBe("off");
        expect(choiceOf({ schedule: SECURITY_CRON.monthly, enabled: true })).toBe("monthly");
        expect(choiceOf({ schedule: "1 1 * * *", enabled: true })).toBeNull();
    });
});

describe("why the last reviews failed", () => {
    it("carries the newest run's reason", () => {
        const runs = [
            run({ failureKind: null, reason: "newest" }),
            run({ failureKind: null, reason: "older" })
        ];
        expect(codeReviewIssues(facts({ runs }))).toEqual([
            { kind: "runs-failing", count: 2, reason: "newest" }
        ]);
    });
});
