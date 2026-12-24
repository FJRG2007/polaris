/**
 * The composite financial health score, ported from the source app's
 * `lib/financial-health/score.ts`: real solvency rather than how spending is
 * distributed. Cash runway, cash-flow direction, the projected end-of-month
 * balance, debt burden and (when the spending split is known) budget
 * discipline are each scored 0-100 and combined with weights; a factor with no
 * data is left out and the rest renormalized. Amounts are cents of one
 * currency. Pure and client-safe.
 */

export type FactorStatus = "good" | "warning" | "critical";
export type HealthStatus = "excellent" | "good" | "fair" | "poor" | "critical";
export type FactorKey = "runway" | "cashFlow" | "forecast" | "debt" | "budget";

export interface HealthFactor {
    readonly key: FactorKey;
    readonly score: number;
    readonly weight: number;
    readonly status: FactorStatus;
    readonly value: number;
    readonly unit: "months" | "percent" | "cents";
}

export type AlertType = "negativeForecast" | "belowFloorForecast" | "noEmergencyFund" | "lowEmergencyFund" | "negativeCashFlow" | "lowSavingsRate" | "overIndebted" | "highDebt" | "healthy";

export interface HealthAlert {
    readonly type: AlertType;
    readonly severity: "critical" | "warning" | "info";
    readonly cents?: number;
    readonly percent?: number;
    readonly months?: number;
    readonly date?: string;
}

export interface HealthInput {
    readonly balanceCents: number;
    readonly reserveFloorCents: number;
    readonly avgMonthlyIncomeCents: number;
    readonly avgMonthlyExpenseCents: number;
    readonly projectedMonthEndCents: number;
    readonly projectedMonthEndDate: string;
    /** Monthly debt payments over monthly income, in percent; null without income. */
    readonly debtToIncome: number | null;
    /** Shares of income (0-100) spent on needs, on wants, and saved; null when categories do not say. */
    readonly split: { necessary: number; leisure: number; savings: number } | null;
}

export interface HealthResult {
    readonly score: number;
    readonly status: HealthStatus;
    readonly factors: readonly HealthFactor[];
    readonly alerts: readonly HealthAlert[];
    readonly runwayMonths: number;
    readonly cashFlowRate: number;
}

const clamp = (value: number, min = 0, max = 100) => Math.max(min, Math.min(max, value));

function runway(balance: number, expenses: number): HealthFactor {
    const months = expenses > 0 ? balance / expenses : balance > 0 ? 12 : 0;
    const score = months >= 6 ? 100 : months >= 3 ? 70 + ((months - 3) / 3) * 30 : months >= 1 ? 30 + ((months - 1) / 2) * 40 : months * 30;
    return { key: "runway", score: clamp(score), weight: 0.3, status: months < 1 ? "critical" : months < 3 ? "warning" : "good", value: months, unit: "months" };
}

function cashFlow(income: number, expenses: number): HealthFactor {
    const rate = income > 0 ? ((income - expenses) / income) * 100 : expenses > 0 ? -100 : 0;
    const score = rate >= 20 ? 100 : rate >= 0 ? 40 + (rate / 20) * 60 : 40 + rate * 2;
    return { key: "cashFlow", score: clamp(score), weight: 0.25, status: rate < 0 ? "critical" : rate < 10 ? "warning" : "good", value: rate, unit: "percent" };
}

function forecast(monthEnd: number, floor: number, expenses: number): HealthFactor {
    const score = monthEnd < 0 ? 0 : monthEnd < floor ? (monthEnd / Math.max(floor, 1)) * 40 : 60 + ((monthEnd - floor) / Math.max(expenses, 1)) * 40;
    return { key: "forecast", score: clamp(score), weight: 0.25, status: monthEnd < 0 ? "critical" : monthEnd < floor ? "warning" : "good", value: monthEnd, unit: "cents" };
}

function debt(dti: number | null): HealthFactor | null {
    if (dti === null) return null;
    const score = dti <= 20 ? 100 : dti <= 36 ? 100 - ((dti - 20) / 16) * 40 : dti <= 43 ? 60 - ((dti - 36) / 7) * 30 : 30 - (dti - 43);
    return { key: "debt", score: clamp(score), weight: 0.1, status: dti > 40 ? "critical" : dti > 35 ? "warning" : "good", value: dti, unit: "percent" };
}

function budget(split: HealthInput["split"]): HealthFactor | null {
    if (!split) return null;
    const score = clamp(100 - (Math.max(0, split.necessary - 50) * 1.5 + Math.max(0, split.leisure - 30) * 2 + Math.max(0, 20 - split.savings) * 2));
    return { key: "budget", score, weight: 0.1, status: score >= 75 ? "good" : score >= 50 ? "warning" : "critical", value: score, unit: "percent" };
}

export function computeHealth(input: HealthInput): HealthResult {
    const run = runway(input.balanceCents, input.avgMonthlyExpenseCents);
    const flow = cashFlow(input.avgMonthlyIncomeCents, input.avgMonthlyExpenseCents);
    const ahead = forecast(input.projectedMonthEndCents, input.reserveFloorCents, input.avgMonthlyExpenseCents);
    const owed = debt(input.debtToIncome);
    const split = budget(input.split);
    const present = [run, flow, ahead, ...(owed ? [owed] : []), ...(split ? [split] : [])];
    const total = present.reduce((sum, factor) => sum + factor.weight, 0);
    const factors = present.map((factor) => ({ ...factor, weight: factor.weight / total }));
    const score = Math.round(factors.reduce((sum, factor) => sum + factor.score * factor.weight, 0));
    let status: HealthStatus = score >= 80 ? "excellent" : score >= 65 ? "good" : score >= 50 ? "fair" : score >= 35 ? "poor" : "critical";
    // A solvency problem caps the label, whatever the average says.
    if ([run, flow, ahead].some((factor) => factor.status === "critical") && (status === "excellent" || status === "good")) status = "fair";
    if (owed?.status === "critical" && status === "excellent") status = "good";
    const alerts: HealthAlert[] = [];
    if (input.projectedMonthEndCents < 0) alerts.push({ type: "negativeForecast", severity: "critical", cents: input.projectedMonthEndCents, date: input.projectedMonthEndDate });
    else if (input.projectedMonthEndCents < input.reserveFloorCents) alerts.push({ type: "belowFloorForecast", severity: "warning", cents: input.projectedMonthEndCents, date: input.projectedMonthEndDate });
    if (run.value < 1) alerts.push({ type: "noEmergencyFund", severity: "critical", months: run.value });
    else if (run.value < 3) alerts.push({ type: "lowEmergencyFund", severity: "warning", months: run.value });
    if (flow.value < 0) alerts.push({ type: "negativeCashFlow", severity: "critical", percent: flow.value });
    else if (flow.value < 10) alerts.push({ type: "lowSavingsRate", severity: "warning", percent: flow.value });
    if (input.debtToIncome !== null && input.debtToIncome > 40) alerts.push({ type: "overIndebted", severity: "critical", percent: input.debtToIncome });
    else if (input.debtToIncome !== null && input.debtToIncome > 35) alerts.push({ type: "highDebt", severity: "warning", percent: input.debtToIncome });
    if (alerts.length === 0 && score >= 80) alerts.push({ type: "healthy", severity: "info" });
    return { score, status, factors, alerts, runwayMonths: run.value, cashFlowRate: flow.value };
}
