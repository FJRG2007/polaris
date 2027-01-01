/**
 * Offers a provider has announced, each only as its official page states it.
 * One shows on the matching accounts from its start to its end and then drops
 * out by itself.
 *
 * Client-safe.
 */

import type { PlanProvider } from "./shape";

export interface PlanPromotion {
    readonly id: string;
    readonly provider: PlanProvider;
    /** The plans the page names as included. */
    readonly plans: readonly string[];
    readonly multiplier: number;
    readonly start: number;
    readonly end: number;
    /** The zone the page states its dates in: the day shown is the announced one. */
    readonly timeZone: string;
    readonly url: string;
}

export const PLAN_PROMOTIONS: readonly PlanPromotion[] = [
    {
        // "From December 21, 2026 at 11am PT to January 3, 2027 at 4pm PT".
        // Seat-based Enterprise is left out: the page excludes some Enterprise
        // organizations, and a sign-in does not say which kind it is.
        id: "claude-holiday-2026",
        provider: "claude",
        plans: ["pro", "max", "ultra", "team"],
        multiplier: 2,
        start: Date.parse("2026-12-21T11:00:00-08:00"),
        end: Date.parse("2027-01-03T16:00:00-08:00"),
        timeZone: "America/Los_Angeles",
        url: "https://support.claude.com/en/articles/19096155-holiday-2026-usage-promotion"
    }
];

export interface ActivePromotion extends PlanPromotion {
    /** The account does not say its plan, so the line names who it is for. */
    readonly planUnknown: boolean;
}

/** The offers running now for an account of this provider and plan. Pure. */
export function promotionsFor(
    provider: PlanProvider,
    plan: string | null,
    now: number,
    all: readonly PlanPromotion[] = PLAN_PROMOTIONS
): ActivePromotion[] {
    const own = plan?.toLowerCase().match(/[a-z]+/)?.[0] ?? null;
    return all
        .filter((promo) => promo.provider === provider && now >= promo.start && now < promo.end)
        .filter((promo) => own === null || promo.plans.includes(own))
        .map((promo) => ({ ...promo, planUnknown: own === null }));
}
