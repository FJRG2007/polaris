import { describe, expect, it } from "vitest";
import * as shape from "@/lib/polar/plan-usage/shape";
import * as parsers from "@/lib/polar/plan-usage/parsers";
import { promotionsFor } from "@/lib/polar/plan-usage/promotions";

const RESET = "2027-01-01T12:00:00Z";

describe("provider answers", () => {
    it("reads the GLM coding plan, and its tool calls never count as the plan's limit", () => {
        const reset = 1_798_800_000_000;
        const parsed = parsers.parseGlmQuota({
            code: 200,
            success: true,
            data: {
                level: "pro",
                limits: [
                    { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 12, nextResetTime: reset },
                    { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 40 },
                    { type: "TIME_LIMIT", unit: 5, number: 1, usage: 1000, currentValue: 950, percentage: 95 },
                    { type: "SOMETHING_NEW", percentage: 99 }
                ]
            }
        })!;
        expect(parsed.windows.map((each) => [each.kind, each.label, each.usedPercent])).toEqual([
            ["session", null, 12],
            ["weekly", null, 40],
            ["monthly", shape.TOOLS_LABEL, 95]
        ]);
        expect(parsed.windows[0]!.resetsAt).toBe(reset);
        expect(parsed.plan).toBe("pro");
        expect(shape.tightestWindow(parsed.windows, 0)?.kind).toBe("weekly");
        // A refusal inside a 200 is not a plan with nothing used.
        expect(parsers.parseGlmQuota({ code: 1001, success: false, msg: "no" })).toBeNull();
    });

    it("reads Kimi Code's counts, written as text, with or without the weekly one", () => {
        const limits = [
            {
                window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
                detail: { limit: "200", remaining: "50", resetTime: RESET }
            }
        ];
        const usage = { limit: "2000", used: "500", resetTime: RESET };
        expect(parsers.parseKimiUsage({ usage, limits })!.windows).toEqual([
            { kind: "session", label: null, usedPercent: 75, resetsAt: Date.parse(RESET) },
            { kind: "weekly", label: null, usedPercent: 25, resetsAt: Date.parse(RESET) }
        ]);
        expect(parsers.parseKimiUsage({ limits })!.windows).toHaveLength(1);
        expect(parsers.parseKimiUsage({ error: "no" })).toBeNull();
    });

    it("reads MiniMax's plan, whose count is what is left, or its percentage left", () => {
        const end = 1_798_900_000_000;
        const coding = {
            model_name: "MiniMax-M2",
            end_time: end,
            current_interval_total_count: 1500,
            current_interval_usage_count: 1200,
            current_weekly_total_count: 0,
            current_weekly_usage_count: 0,
            current_weekly_remaining_percent: 40
        };
        const parsed = parsers.parseMiniMaxRemains({
            model_remains: [{ model_name: "video", current_interval_total_count: 3 }, coding],
            base_resp: { status_code: 0 }
        })!;
        expect(parsed.windows).toEqual([
            { kind: "session", label: null, usedPercent: 20, resetsAt: end },
            { kind: "weekly", label: null, usedPercent: 60, resetsAt: null }
        ]);
        expect(parsers.miniMaxRefusal({ base_resp: { status_code: 0 } })).toBeNull();
        expect(parsers.miniMaxRefusal({ base_resp: { status_code: 1004 } })).toBe("signed-out");
        expect(parsers.miniMaxRefusal({ base_resp: { status_code: 2049 } })).toBe("no-access");
    });

    it("reads Claude's windows, model weeklies and extra usage", () => {
        const parsed = parsers.parseClaudeUsage({
            five_hour: { utilization: 42, resets_at: RESET },
            seven_day: { utilization: 130, resets_at: 1_798_800_000 },
            limits: [
                {
                    kind: "weekly_scoped",
                    percent: 7,
                    resets_at: RESET,
                    scope: { model: { display_name: "Fable" } }
                },
                { kind: "something-new" }
            ],
            seven_day_fable: { utilization: 99 },
            seven_day_opus: null,
            spend: {
                used: { amount_minor: 1234, exponent: 2, currency: "USD" },
                limit: { amount_minor: 5000, exponent: 2 },
                enabled: true
            }
        })!;
        expect(
            parsed.windows.map((window) => [window.kind, window.label, window.usedPercent])
        ).toEqual([
            ["session", null, 42],
            ["weekly", null, 100],
            ["model-weekly", "Fable", 7]
        ]);
        expect(parsed.windows[0]!.resetsAt).toBe(Date.parse(RESET));
        expect(parsed.windows[1]!.resetsAt).toBe(1_798_800_000_000);
        expect(parsed.spend).toEqual({ used: 12.34, limit: 50, currency: "USD", enabled: true });
    });

    it("keeps what parses when a field is wrong, and bounds a seat by its spend cap", () => {
        expect(
            parsers.parseClaudeUsage({
                five_hour: "nope",
                extra_usage: { monthly_limit: 2000, used_credits: 500 }
            })!.windows
        ).toEqual([{ kind: "monthly", label: null, usedPercent: 25, resetsAt: null }]);
        expect(parsers.parseClaudeUsage("<html>")).toBeNull();
    });

    it("reads Claude Code's status line and rate event", () => {
        expect(
            parsers.parseClaudeStatusLine({
                rate_limits: { five_hour: { used_percentage: 33.5, resets_at: 1_798_800_000 } }
            })
        ).toEqual([
            { kind: "session", label: null, usedPercent: 33.5, resetsAt: 1_798_800_000_000 }
        ]);
        expect(parsers.parseClaudeStatusLine({ model: {} })).toEqual([]);
        expect(
            parsers.parseClaudeRateEvent({
                status: "allowed_warning",
                rateLimitType: "seven_day",
                utilization: 0.85
            })
        ).toMatchObject({ kind: "weekly", usedPercent: 85 });
        expect(
            parsers.parseClaudeRateEvent({
                status: "rejected",
                rateLimitType: "five_hour",
                resetsAt: 1_798_800_000
            })
        ).toMatchObject({ kind: "session", usedPercent: 100 });
        expect(
            parsers.parseClaudeRateEvent({ status: "allowed", rateLimitType: "overage" })
        ).toBeNull();
    });

    it("classes Codex windows by their length and reads credits and resets", () => {
        const parsed = parsers.parseCodexUsage({
            plan_type: "plus",
            rate_limit: {
                primary_window: {
                    used_percent: 10,
                    limit_window_seconds: 604_800,
                    reset_at: 1_798_800_000
                },
                secondary_window: null
            },
            credits: { has_credits: true, balance: "12.5" },
            rate_limit_reset_credits: {
                available_count: 1,
                credits: [
                    { status: "available", expires_at: "2027-01-09T00:00:00Z" },
                    { status: "redeemed", expires_at: "2027-01-02T00:00:00Z" }
                ]
            }
        })!;
        expect(parsed.plan).toBe("plus");
        expect(parsed.windows).toEqual([
            { kind: "weekly", label: null, usedPercent: 10, resetsAt: 1_798_800_000_000 }
        ]);
        expect(parsed.balances[0]).toMatchObject({ amount: 12.5, currency: null });
        expect(parsed.resetCredits).toEqual({
            available: 1,
            nextExpiresAt: Date.parse("2027-01-09T00:00:00Z"),
            expiries: [Date.parse("2027-01-09T00:00:00Z")]
        });
    });

    it("reads Copilot, DeepSeek and Mistral", () => {
        const copilot = parsers.parseCopilotUsage({
            copilot_plan: "individual",
            quota_reset_date: "2027-02-01",
            quota_snapshots: {
                premium_interactions: { entitlement: 300, percent_remaining: 40 },
                chat: { unlimited: true },
                completions: { entitlement: 0, percent_remaining: 0 }
            }
        })!;
        expect(copilot.windows).toEqual([
            {
                kind: "monthly",
                label: "premium",
                usedPercent: 60,
                resetsAt: Date.parse("2027-02-01")
            }
        ]);
        expect(
            parsers.parseDeepSeekBalance({
                balance_infos: [
                    {
                        currency: "usd",
                        total_balance: "5.00",
                        granted_balance: "1.00",
                        topped_up_balance: "4.00"
                    }
                ]
            })!.balances
        ).toEqual([{ currency: "USD", amount: 5, granted: 1, toppedUp: 4, unlimited: false }]);
        expect(
            parsers.parseMistralBudget({
                vibe_budget: { usage_percentage: 12, initial_budget: 10 }
            })!.windows
        ).toHaveLength(1);
        expect(parsers.parseMistralBudget({ vibe_budget: null })!.windows).toEqual([]);
    });
});

describe("the holiday offer", () => {
    // 2026-12-21 11am to 2027-01-03 4pm, Pacific time (UTC-8).
    const start = Date.parse("2026-12-21T19:00:00Z");
    const end = Date.parse("2027-01-04T00:00:00Z");

    it("runs from its first instant to just before its last, whatever the reader's zone", () => {
        expect(promotionsFor("claude", "max", start - 1)).toEqual([]);
        expect(promotionsFor("claude", "max", start)).toHaveLength(1);
        expect(promotionsFor("claude", "max", end - 1)[0]).toMatchObject({
            multiplier: 2,
            planUnknown: false
        });
        expect(promotionsFor("claude", "max", end)).toEqual([]);
    });

    it("is for the named plans only, and says who it is for when the plan is unknown", () => {
        expect(promotionsFor("claude", "free", start)).toEqual([]);
        expect(promotionsFor("claude", "enterprise", start)).toEqual([]);
        expect(promotionsFor("claude", "max_20x", start)).toHaveLength(1);
        expect(promotionsFor("claude", null, start)[0]!.planUnknown).toBe(true);
        expect(promotionsFor("codex", "plus", start)).toEqual([]);
    });
});

describe("meter rules", () => {
    it("tones on the rounded figure", () => {
        expect([79.4, 79.5, 99.4, 99.5].map(shape.toneOf)).toEqual([
            "success",
            "warning",
            "warning",
            "danger"
        ]);
        expect(shape.shownPercent(79.5, "left")).toBe(20);
    });

    it("empties a window whose reset has passed and leaves model weeklies out of the tightest", () => {
        const windows: shape.PlanWindow[] = [
            { kind: "session", label: null, usedPercent: 90, resetsAt: 1000 },
            { kind: "weekly", label: null, usedPercent: 20, resetsAt: 10_000_000 },
            { kind: "model-weekly", label: "Fable", usedPercent: 100, resetsAt: null }
        ];
        expect(shape.tightestWindow(windows, 500)?.kind).toBe("session");
        expect(shape.tightestWindow(windows, 2000)?.kind).toBe("weekly");
        expect(shape.countdown(2 * 3_600_000 + 5 * 60_000, 0)).toEqual({
            days: 0,
            hours: 2,
            minutes: 5
        });
    });
});
