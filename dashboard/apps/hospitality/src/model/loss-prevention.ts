/**
 * A venue's loss prevention settings. Stored on the venue as JSON and read
 * total: a venue that never saved them, or a value that no longer parses,
 * gets the defaults below, which are the strict ones.
 *
 * Pure, shared by the server (which enforces) and the settings screen.
 */

import { z } from "zod";

export const lossPreventionSchema = z.object({
    /** A manager never approves a step on a check of their own: someone else's PIN does. */
    secondPerson: z.boolean(),
    /** Opening the drawer with no sale needs a manager. */
    noSaleApproval: z.boolean(),
    /** A counted drawer this far off what was expected (minor units, either way) is flagged. */
    varianceTolerance: z.number().int().min(0).max(1_000_000),
    /** A person is flagged when their rate of a kind of exception is this many times the venue's. */
    outlierFactor: z.number().min(1.2).max(10),
    /** ...and they have at least this many of it in the period, so one void on a quiet day is not an alarm. */
    outlierMinimum: z.number().int().min(1).max(100),
    /** A closed shift with something flagged rings the managers' bell. */
    alertManagers: z.boolean()
});

export type LossPrevention = z.infer<typeof lossPreventionSchema>;

export const LOSS_PREVENTION_DEFAULTS: LossPrevention = {
    secondPerson: true,
    noSaleApproval: true,
    varianceTolerance: 200,
    outlierFactor: 2,
    outlierMinimum: 3,
    alertManagers: true
};

/** The stored column read total: each field that is missing or unreadable takes its default. */
export function readLossPrevention(raw: unknown): LossPrevention {
    const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const shape = lossPreventionSchema.shape;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(shape) as (keyof LossPrevention)[]) {
        const parsed = shape[key].safeParse(row[key]);
        out[key] = parsed.success ? parsed.data : LOSS_PREVENTION_DEFAULTS[key];
    }
    return out as LossPrevention;
}

export const lossPreventionInput = z.object({ venueId: z.string().uuid(), settings: lossPreventionSchema });

/** The periods the exceptions report covers: the last closed shift, or the days up to now. */
export const REPORT_PERIODS = ["shift", "day", "week", "month"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export const exceptionsInput = z.object({ venueId: z.string().uuid(), period: z.enum(REPORT_PERIODS) });

/** A no-sale: the drawer opened with nothing sold, always with a reason. */
export const noSaleInput = z.object({
    id: z.string().uuid(),
    venueId: z.string().uuid(),
    reason: z.string().trim().min(1).max(200),
    pin: z.string().trim().regex(/^\d{4,8}$/).optional()
});
