/**
 * Finance's planning arithmetic: loans, goals, budgets, the forecast and the
 * health score.
 */

import { describe, expect, it } from "vitest";
import { computeHealth } from "@polaris-app/finance/src/model/health";
import { amortize, budgetUse, forecastBalance, goalProgress, monthEnd, monthlyPayment } from "@polaris-app/finance/src/model/plan";
import { readScenario, scenarioFlows, withScenario, type ScenarioEntry } from "@polaris-app/finance/src/model/scenario";

describe("loans", () => {
    it("amortizes a fixed payment and refuses one that never covers the interest", () => {
        const payment = monthlyPayment(1_000_000, 500, 12);
        expect(payment).toBe(85608);
        const plan = amortize(1_000_000, 500, payment, "2026-01-15");
        expect(plan.months).toBe(12);
        expect(plan.payoffDate).toBe("2027-01-15");
        expect(plan.totalInterestCents).toBeGreaterThan(27_000);
        expect(plan.totalInterestCents).toBeLessThan(27_400);
        expect(amortize(1_000_000, 1200, 10_000, "2026-01-15")).toEqual({ months: null, totalInterestCents: 0, payoffDate: null });
        expect(amortize(120_000, 0, 10_000, "2026-01-31").payoffDate).toBe("2027-01-31");
    });
});

describe("goals and budgets", () => {
    it("says how far a goal is and what it needs a month", () => {
        expect(goalProgress(100_000, 25_000, "2027-12-02", "2026-12-02")).toMatchObject({ percent: 25, remainingCents: 75_000, late: false });
        expect(goalProgress(100_000, 25_000, "2027-12-02", "2026-12-02").monthlyNeededCents).toBe(6255);
        expect(goalProgress(100_000, 120_000, null, "2026-12-02")).toMatchObject({ percent: 100, remainingCents: 0, monthlyNeededCents: null });
        expect(goalProgress(100_000, 0, "2026-11-01", "2026-12-02")).toMatchObject({ late: true, monthlyNeededCents: 100_000 });
    });

    it("marks a budget near at 80% and over past 100%", () => {
        expect(budgetUse(10_000, 7_000).status).toBe("ok");
        expect(budgetUse(10_000, 8_000).status).toBe("near");
        expect(budgetUse(10_000, 12_000)).toEqual({ percent: 120, leftCents: -2_000, status: "over" });
    });
});

describe("forecast", () => {
    it("moves the balance on each scheduled day and finds its lowest point", () => {
        const forecast = forecastBalance(50_000, [
            { date: "2026-12-05", cents: -60_000, label: "Rent" },
            { date: "2026-12-28", cents: 200_000, label: "Salary" },
            { date: "2026-11-30", cents: -999_999, label: "Past" }
        ], "2026-12-02", 30);
        expect(forecast.days).toHaveLength(31);
        expect(forecast.lowest).toEqual({ date: "2026-12-05", balanceCents: -10_000 });
        expect(forecast.end.balanceCents).toBe(190_000);
        expect(monthEnd("2026-02-10")).toBe("2026-02-28");
    });
});

describe("health score", () => {
    const base = { reserveFloorCents: 0, projectedMonthEndDate: "2026-12-31", debtToIncome: null, split: null };

    it("scores a solvent book well and a negative forecast as critical", () => {
        const solid = computeHealth({ ...base, balanceCents: 1_200_000, avgMonthlyIncomeCents: 300_000, avgMonthlyExpenseCents: 200_000, projectedMonthEndCents: 1_250_000 });
        expect(solid.score).toBeGreaterThanOrEqual(80);
        expect(solid.status).toBe("excellent");
        expect(solid.alerts).toEqual([{ type: "healthy", severity: "info" }]);
        expect(solid.factors.reduce((sum, factor) => sum + factor.weight, 0)).toBeCloseTo(1);
        const broke = computeHealth({ ...base, balanceCents: 10_000, avgMonthlyIncomeCents: 100_000, avgMonthlyExpenseCents: 150_000, projectedMonthEndCents: -20_000 });
        expect(broke.status).toBe("critical");
        expect(broke.alerts.map((alert) => alert.type)).toEqual(["negativeForecast", "noEmergencyFund", "negativeCashFlow"]);
    });

    it("caps the label when solvency is critical, whatever the average", () => {
        const capped = computeHealth({ ...base, balanceCents: 5_000_000, avgMonthlyIncomeCents: 100_000, avgMonthlyExpenseCents: 130_000, projectedMonthEndCents: 4_900_000, debtToIncome: 10 });
        expect(capped.status).toBe("fair");
    });
});

describe("what-if scenarios", () => {
    const entry = (patch: Partial<ScenarioEntry> = {}): ScenarioEntry => ({ id: "e", label: "", direction: "out", amountCents: 1000, frequency: "monthly", start: "2026-12-10", end: null, ...patch });
    const days = ["2026-12-01", "2026-12-10", "2027-01-10", "2027-01-11"].map((date) => ({ date, balanceCents: 5000 }));

    it("expands entries on their days, never before they start or after they end", () => {
        expect(scenarioFlows([entry()], "2026-12-01", "2027-02-15").map((flow) => flow.date)).toEqual(["2026-12-10", "2027-01-10", "2027-02-10"]);
        expect(scenarioFlows([entry({ end: "2027-01-01" })], "2026-12-01", "2027-02-15")).toEqual([{ date: "2026-12-10", cents: -1000 }]);
        expect(scenarioFlows([entry({ frequency: "once", direction: "in", start: "2027-01-11" })], "2026-12-01", "2027-02-15")).toEqual([{ date: "2027-01-11", cents: 1000 }]);
    });

    it("lays the flows over the forecast and works out its lowest and last day again", () => {
        const projected = withScenario({ days }, [entry(), entry({ id: "b", frequency: "once", direction: "in", amountCents: 500, start: "2027-01-11" })]);
        expect(projected.days.map((day) => day.balanceCents)).toEqual([5000, 4000, 3000, 3500]);
        expect(projected.lowest).toEqual({ date: "2027-01-10", balanceCents: 3000 });
        expect(projected.end.balanceCents).toBe(3500);
    });

    it("reads back only what still parses", () => {
        expect(readScenario(JSON.stringify([entry()]))).toHaveLength(1);
        expect(readScenario("not json")).toEqual([]);
        expect(readScenario(JSON.stringify([{ ...entry(), amountCents: -1 }]))).toEqual([]);
    });
});
