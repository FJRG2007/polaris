/**
 * An alert: the automation "New alert" makes, its reminders while it stays past
 * the line, and the one open notice the recovery closes.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dispatch = vi.hoisted(() => ({
    notify: vi.fn(async (_input: Record<string, unknown>) => ({ inapp: "sent" })),
    emailNotice: vi.fn(async () => ({ status: "sent", detail: null })),
    deliverToDestination: vi.fn(async () => ({ status: "sent", detail: null }))
}));
const notices = vi.hoisted(() => ({
    resolveCondition: vi.fn(async (_key: string, _options: unknown) => 1)
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k".repeat(64) }) }));
vi.mock("@/lib/automations/engine", () => ({
    loadGraph: async () => null,
    startRun: async () => null
}));
vi.mock("@/lib/automations/runner", () => ({ automationRunner: async () => null }));
vi.mock("@/lib/notifications/dispatch", () => dispatch);
vi.mock("@/lib/notification-service", () => notices);
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (_key: string, values: { name: string }) => `Recovered: ${values.name}`
}));

const thresholds = await import("../../src/lib/automations/thresholds");
const { deliverAutomationNotice } = await import("../../src/lib/automations/notice");

const SUBJECT = "0192f6a0-0000-7000-8000-0000000000aa";
const RULE = {
    name: "Server hot",
    source: "host.cpu",
    subjectId: SUBJECT,
    comparator: "gt",
    value: 90,
    minutes: 2,
    severity: "critical",
    repeatMinutes: 5
};
const t0 = Date.parse("2030-01-01T00:00:00Z");
const at = (minute: number) => new Date(t0 + minute * 60_000);

beforeEach(() => {
    dispatch.notify.mockClear();
    notices.resolveCondition.mockReset().mockResolvedValue(1);
});

describe("the rule a new alert makes", () => {
    it("is a threshold that also fires on recovery, then one alert notice", () => {
        const graph = core.alertRuleGraph(core.alertRuleSchema.parse(RULE), "UTC");
        expect(core.automationGraphSchema.safeParse(graph).success).toBe(true);
        const [trigger, notify] = graph.nodes;
        expect(trigger?.config).toMatchObject({ streak: 2, recovery: true, repeatMinutes: 5 });
        expect(notify?.config).toMatchObject({
            title: "Server hot",
            alert: { severity: "critical", tellRecovery: true }
        });
        expect(graph.edges).toEqual([
            { from: { node: trigger?.id, port: "next" }, to: { node: notify?.id } }
        ]);
        expect(core.CORE_NODE_CONFIGS["core.notify"].safeParse(notify?.config).success).toBe(true);
    });

    it("refuses one without a name, a subject or a sensible reminder", () => {
        for (const change of [{ name: " " }, { subjectId: "" }, { repeatMinutes: 1 }])
            expect(core.alertRuleSchema.safeParse({ ...RULE, ...change }).success).toBe(false);
    });
});

describe("an alert that stays past the line", () => {
    const config = core.thresholdConfigSchema.parse({
        source: "host.cpu",
        subjectId: SUBJECT,
        value: 90,
        streak: 2,
        repeatMinutes: 5
    });

    function feed(values: number[]) {
        let memory = thresholds.readMemory(null, "c");
        const said: string[] = [];
        values.forEach((value, minute) => {
            const result = thresholds.judge(memory, config, { value, at: at(minute) }, at(minute));
            memory = result.memory;
            if (result.crossing) said.push(`${minute}:${result.crossing.state}`);
            if (result.reminder) said.push(`${minute}:reminder`);
        });
        return said;
    }

    it("fires after the duration, reminds at the interval and stops on recovery", () => {
        const hot = Array<number>(12).fill(95);
        expect(feed([...hot, 10, 10, 95])).toEqual([
            "1:alarm",
            "6:reminder",
            "11:reminder",
            "12:ok"
        ]);
    });

    it("does not remind on a sample that is back under the line", () => {
        expect(feed([95, 95, 95, 95, 95, 95, 10])).toEqual(["1:alarm", "6:ok"]);
    });
});

describe("an alert's notice", () => {
    const BASE = {
        userId: "user-1",
        event: "alerts.urgent",
        title: "Server hot",
        body: "95",
        href: "/automations/a1",
        metadata: {},
        delivery: core.DEFAULT_NOTICE_DELIVERY
    };
    const alert = { condition: "automation:a1:alert:t", recovered: false, tellRecovery: true };

    it("is held as one condition that reminders bring back", async () => {
        await deliverAutomationNotice({ ...BASE, alert });
        expect(dispatch.notify.mock.calls[0]?.[0]).toMatchObject({
            condition: alert.condition,
            resurface: true,
            remind: true
        });
        expect(notices.resolveCondition).not.toHaveBeenCalled();
    });

    it("closes the open notice on recovery without raising a second one", async () => {
        const result = await deliverAutomationNotice({
            ...BASE,
            alert: { ...alert, recovered: true }
        });
        expect(notices.resolveCondition).toHaveBeenCalledWith(
            alert.condition,
            expect.objectContaining({
                recovery: expect.objectContaining({ title: "Recovered: Server hot" })
            })
        );
        expect(dispatch.notify).not.toHaveBeenCalled();
        expect(result.delivered).toEqual(["bell"]);
    });

    it("says the recovery as a new notice when none was open", async () => {
        notices.resolveCondition.mockResolvedValue(0);
        await deliverAutomationNotice({ ...BASE, alert: { ...alert, recovered: true } });
        expect(dispatch.notify).toHaveBeenCalledTimes(1);
        expect(dispatch.notify.mock.calls[0]?.[0]).not.toHaveProperty("condition");
    });

    it("closes quietly when the recovery is not to be told", async () => {
        const result = await deliverAutomationNotice({
            ...BASE,
            alert: { ...alert, recovered: true, tellRecovery: false }
        });
        expect(notices.resolveCondition).toHaveBeenCalledTimes(1);
        expect(dispatch.notify).not.toHaveBeenCalled();
        expect(result.delivered).toEqual([]);
    });
});
