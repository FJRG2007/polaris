/**
 * What each provider answers about usage, made into one shape. Every field is
 * optional and a part that does not parse is left out rather than failing the
 * rest: these endpoints are not versioned contracts.
 *
 * Pure.
 */

import { z } from "zod";
import * as shape from "./shape";

export type Parsed = Pick<
    shape.PlanReading,
    "windows" | "spend" | "balances" | "resetCredits" | "plan"
>;

const NOTHING: Parsed = { windows: [], spend: null, balances: [], resetCredits: null, plan: null };

/** A field that reads as absent instead of failing the object around it. */
const loose = <T extends z.ZodTypeAny>(schema: T) => schema.nullish().catch(undefined);

/** A number, or a string of one; anything else is absent. */
const amount = loose(
    z.union([
        z.number().finite(),
        z
            .string()
            .trim()
            .regex(/^-?\d+(\.\d+)?$/)
            .transform(Number)
    ])
);
const text = loose(z.string().trim().min(1).max(200));
const percent = (value: number) => Math.min(100, Math.max(0, value));

/** Epoch seconds or milliseconds, a numeric string, or a date: epoch ms, or null. */
export function instant(value: unknown): number | null {
    if (typeof value !== "number" && typeof value !== "string") return null;
    if (typeof value === "string" && value.trim() === "") return null;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
        if (numeric <= 0) return null;
        // 1e10 separates epoch seconds from milliseconds.
        return numeric > 10_000_000_000 ? numeric : numeric * 1000;
    }
    const parsed = Date.parse(String(value));
    return Number.isNaN(parsed) ? null : parsed;
}

function window(
    kind: shape.PlanWindowKind,
    label: string | null,
    used: number | null | undefined,
    resetsAt: unknown
): shape.PlanWindow | null {
    return typeof used === "number"
        ? { kind, label, usedPercent: percent(used), resetsAt: instant(resetsAt) }
        : null;
}

const kept = <T>(values: Array<T | null | undefined>): T[] =>
    values.filter((value): value is T => value != null);

// ---------------------------------------------------------------- Claude

const claudeWindow = z.object({
    utilization: amount,
    used_percentage: amount,
    resets_at: z.unknown()
});
const money = z.union([
    z.number().finite(),
    z.object({
        amount_minor: z.number().finite(),
        currency: text,
        exponent: loose(z.number().int().min(0).max(6))
    })
]);
type Money = z.infer<typeof money>;
const claudeSchema = z.object({
    five_hour: loose(claudeWindow),
    seven_day: loose(claudeWindow),
    seven_day_opus: loose(claudeWindow),
    seven_day_sonnet: loose(claudeWindow),
    fable_weekly: loose(claudeWindow),
    fable_seven_day: loose(claudeWindow),
    seven_day_fable: loose(claudeWindow),
    limits: loose(
        z
            .array(
                loose(
                    z.object({
                        kind: text,
                        percent: amount,
                        resets_at: z.unknown(),
                        scope: loose(z.object({ model: loose(z.object({ display_name: text })) }))
                    })
                )
            )
            .max(50)
    ),
    spend: loose(
        z.object({
            used: loose(money),
            limit: loose(money),
            cap: loose(z.object({ money: loose(money) })),
            balance: loose(money),
            enabled: loose(z.boolean())
        })
    ),
    extra_usage: loose(
        z.object({
            is_enabled: loose(z.boolean()),
            monthly_limit: amount,
            used_credits: amount,
            currency: text,
            decimal_places: loose(z.number().int().min(0).max(6))
        })
    )
});

const major = (value: Money | null | undefined): number | null =>
    value == null
        ? null
        : typeof value === "number"
          ? value
          : value.amount_minor / 10 ** (value.exponent ?? 2);
const currencyOf = (value: Money | null | undefined): string | null =>
    value && typeof value === "object" ? (value.currency ?? null) : null;

/** `GET api.anthropic.com/api/oauth/usage`. Null when it is not that answer. */
export function parseClaudeUsage(json: unknown): Parsed | null {
    const parsed = claudeSchema.safeParse(json);
    if (!parsed.success) return null;
    const data = parsed.data;
    const plain = (
        kind: shape.PlanWindowKind,
        label: string | null,
        raw: z.infer<typeof claudeWindow> | null | undefined
    ) => (raw ? window(kind, label, raw.utilization ?? raw.used_percentage, raw.resets_at) : null);
    const scoped = kept(
        (data.limits ?? []).map((limit) => {
            const name = limit?.scope?.model?.display_name;
            return limit?.kind === "weekly_scoped" && name
                ? window("model-weekly", name, limit.percent, limit.resets_at)
                : null;
        })
    );
    const named: Array<[string, z.infer<typeof claudeWindow> | null | undefined]> = [
        ["Fable", data.fable_weekly ?? data.fable_seven_day ?? data.seven_day_fable],
        ["Opus", data.seven_day_opus],
        ["Sonnet", data.seven_day_sonnet]
    ];
    const models = [
        ...scoped,
        ...kept(
            named
                .filter(
                    ([name]) =>
                        !scoped.some((entry) => entry.label?.toLowerCase() === name.toLowerCase())
                )
                .map(([name, raw]) => plain("model-weekly", name, raw))
        )
    ];
    const windows = kept([
        plain("session", null, data.five_hour),
        plain("weekly", null, data.seven_day),
        ...models
    ]);

    let spend: shape.PlanSpend | null = null;
    const balances: shape.PlanBalance[] = [];
    const rich = data.spend;
    if (rich) {
        const limit = major(rich.limit) ?? major(rich.cap?.money);
        const balance = major(rich.balance);
        const currency =
            currencyOf(rich.used) ?? currencyOf(rich.limit) ?? currencyOf(rich.balance) ?? "USD";
        if (limit !== null || balance !== null)
            spend = { used: major(rich.used), limit, currency, enabled: rich.enabled === true };
        if (balance !== null)
            balances.push({
                currency,
                amount: balance,
                granted: null,
                toppedUp: null,
                unlimited: false
            });
    }
    const older = data.extra_usage;
    if (!spend && older && typeof older.monthly_limit === "number") {
        const scale = 10 ** (older.decimal_places ?? 2);
        spend = {
            used: typeof older.used_credits === "number" ? older.used_credits / scale : null,
            limit: older.monthly_limit / scale,
            currency: older.currency ?? "USD",
            enabled: older.is_enabled === true
        };
    }
    // A seat with no plan windows is bound by its monthly spend cap alone.
    if (
        !windows.some((entry) => entry.kind !== "model-weekly") &&
        spend?.limit &&
        spend.used !== null
    )
        windows.push({
            kind: "monthly",
            label: null,
            usedPercent: percent((spend.used / spend.limit) * 100),
            resetsAt: null
        });
    return { ...NOTHING, windows, spend, balances };
}

/** A `rate_limit_event` of Claude Code's SDK as a window. `utilization` there is
 *  a fraction of one; the status line's `used_percentage` is out of 100. */
export function parseClaudeRateEvent(info: unknown): shape.PlanWindow | null {
    const parsed = z
        .object({ status: text, rateLimitType: text, utilization: amount, resetsAt: z.unknown() })
        .safeParse(info);
    if (!parsed.success) return null;
    const { status, rateLimitType, utilization, resetsAt } = parsed.data;
    const kinds: Record<string, [shape.PlanWindowKind, string | null]> = {
        five_hour: ["session", null],
        seven_day: ["weekly", null],
        seven_day_opus: ["model-weekly", "Opus"],
        seven_day_sonnet: ["model-weekly", "Sonnet"]
    };
    const found = rateLimitType ? kinds[rateLimitType] : undefined;
    if (!found) return null;
    const used =
        status === "rejected"
            ? 100
            : typeof utilization === "number"
              ? percent(utilization * 100)
              : null;
    if (used === null && instant(resetsAt) === null) return null;
    return { kind: found[0], label: found[1], usedPercent: used, resetsAt: instant(resetsAt) };
}

const lineWindow = z.object({ used_percentage: amount, resets_at: z.unknown() });
const statusLineSchema = z.object({
    rate_limits: z.object({ five_hour: loose(lineWindow), seven_day: loose(lineWindow) })
});

/** The `rate_limits` Claude Code hands its status line. */
export function parseClaudeStatusLine(json: unknown): shape.PlanWindow[] {
    const parsed = statusLineSchema.safeParse(json);
    if (!parsed.success) return [];
    const { five_hour: session, seven_day: weekly } = parsed.data.rate_limits;
    return kept([
        session ? window("session", null, session.used_percentage, session.resets_at) : null,
        weekly ? window("weekly", null, weekly.used_percentage, weekly.resets_at) : null
    ]);
}

// ---------------------------------------------------------------- Codex

const codexWindow = z.object({
    used_percent: amount,
    limit_window_seconds: amount,
    reset_at: z.unknown()
});
const resetCreditsSchema = z.object({
    available_count: amount,
    credits: loose(z.array(loose(z.object({ status: text, expires_at: z.unknown() }))).max(100))
});
const codexSchema = z.object({
    plan_type: text,
    rate_limit: loose(
        z.object({ primary_window: loose(codexWindow), secondary_window: loose(codexWindow) })
    ),
    spend_control: loose(
        z.object({
            individual_limit: loose(z.object({ remaining_percent: amount, reset_at: z.unknown() }))
        })
    ),
    credits: loose(
        z.object({
            has_credits: loose(z.boolean()),
            unlimited: loose(z.boolean()),
            balance: amount
        })
    ),
    rate_limit_reset_credits: loose(resetCreditsSchema)
});

export function parseResetCredits(json: unknown): shape.PlanResetCredits | null {
    const parsed = resetCreditsSchema.safeParse(json);
    if (!parsed.success) return null;
    const open = (parsed.data.credits ?? []).filter(
        (credit) => credit?.status?.toLowerCase() === "available"
    );
    const expiries = kept(open.map((credit) => instant(credit?.expires_at))).sort((a, b) => a - b);
    const available = parsed.data.available_count ?? (parsed.data.credits ? open.length : null);
    if (available === null) return null;
    return {
        available: Math.max(0, Math.floor(available)),
        nextExpiresAt: expiries[0] ?? null,
        expiries
    };
}

/** `GET chatgpt.com/backend-api/wham/usage`. */
export function parseCodexUsage(json: unknown): Parsed | null {
    const parsed = codexSchema.safeParse(json);
    if (!parsed.success) return null;
    const data = parsed.data;
    if (!data.plan_type && !data.rate_limit) return null;
    const windows = kept(
        [data.rate_limit?.primary_window, data.rate_limit?.secondary_window].map((raw, index) => {
            if (!raw) return null;
            const minutes =
                typeof raw.limit_window_seconds === "number" ? raw.limit_window_seconds / 60 : null;
            // Classed by length: a plan with one long window reports it first.
            const kind: shape.PlanWindowKind =
                minutes === null
                    ? index === 0
                        ? "session"
                        : "weekly"
                    : minutes <= 360
                      ? "session"
                      : minutes <= 10_200
                        ? "weekly"
                        : "monthly";
            return window(kind, null, raw.used_percent, raw.reset_at);
        })
    );
    const cap = data.spend_control?.individual_limit;
    if (windows.length === 0 && typeof cap?.remaining_percent === "number")
        windows.push({
            kind: "monthly",
            label: null,
            usedPercent: percent(100 - cap.remaining_percent),
            resetsAt: instant(cap.reset_at)
        });
    const credits = data.credits;
    const balances: shape.PlanBalance[] =
        credits &&
        (credits.unlimited === true ||
            (credits.has_credits === true && typeof credits.balance === "number"))
            ? [
                  {
                      currency: null,
                      amount: Math.max(0, credits.balance ?? 0),
                      granted: null,
                      toppedUp: null,
                      unlimited: credits.unlimited === true
                  }
              ]
            : [];
    return {
        ...NOTHING,
        windows,
        balances,
        plan: data.plan_type ?? null,
        resetCredits: data.rate_limit_reset_credits
            ? parseResetCredits(data.rate_limit_reset_credits)
            : null
    };
}

// ---------------------------------------------------------------- Others

const quota = z.object({
    entitlement: amount,
    remaining: amount,
    percent_remaining: amount,
    unlimited: loose(z.boolean())
});
const copilotSchema = z.object({
    copilot_plan: text,
    access_type_sku: text,
    quota_reset_date_utc: text,
    quota_reset_date: text,
    quota_snapshots: loose(
        z.object({
            premium_interactions: loose(quota),
            chat: loose(quota),
            completions: loose(quota)
        })
    )
});

/** `GET api.github.com/copilot_internal/user`. */
export function parseCopilotUsage(json: unknown): Parsed | null {
    const parsed = copilotSchema.safeParse(json);
    if (!parsed.success) return null;
    const data = parsed.data;
    const resetsAt = data.quota_reset_date_utc ?? data.quota_reset_date ?? null;
    const windows = kept(
        (["premium_interactions", "chat", "completions"] as const).map((name) => {
            const raw = data.quota_snapshots?.[name];
            // No entitlement is no allowance at all, not a full one.
            if (!raw || raw.unlimited === true || raw.entitlement === 0) return null;
            const used =
                typeof raw.percent_remaining === "number"
                    ? 100 - raw.percent_remaining
                    : raw.entitlement && typeof raw.remaining === "number"
                      ? ((raw.entitlement - raw.remaining) / raw.entitlement) * 100
                      : null;
            return window(
                "monthly",
                name === "premium_interactions" ? "premium" : name,
                used,
                resetsAt
            );
        })
    );
    // GitHub calls Copilot Free "individual" too; only the SKU tells them apart.
    const plan =
        data.access_type_sku === "free_limited_copilot" ? "free" : (data.copilot_plan ?? null);
    return { ...NOTHING, windows, plan };
}

const deepseekSchema = z.object({
    balance_infos: z
        .array(
            loose(
                z.object({
                    currency: text,
                    total_balance: amount,
                    granted_balance: amount,
                    topped_up_balance: amount
                })
            )
        )
        .max(8)
});

/** `GET api.deepseek.com/user/balance`. */
export function parseDeepSeekBalance(json: unknown): Parsed | null {
    const parsed = deepseekSchema.safeParse(json);
    if (!parsed.success) return null;
    const balances = kept(
        parsed.data.balance_infos.map((row) =>
            row?.currency &&
            /^[A-Za-z]{3}$/.test(row.currency) &&
            typeof row.total_balance === "number"
                ? {
                      currency: row.currency.toUpperCase(),
                      amount: row.total_balance,
                      granted: row.granted_balance ?? null,
                      toppedUp: row.topped_up_balance ?? null,
                      unlimited: false
                  }
                : null
        )
    );
    return { ...NOTHING, balances };
}

const mistralSchema = z.object({
    vibe_budget: loose(
        z.object({ usage_percentage: amount, initial_budget: amount, reset_at: z.unknown() })
    )
});

/** `GET api.mistral.ai/v1/billing/budget`: no budget is no window. */
export function parseMistralBudget(json: unknown): Parsed | null {
    const parsed = mistralSchema.safeParse(json);
    if (!parsed.success) return null;
    const budget = parsed.data.vibe_budget;
    const monthly =
        budget && (budget.initial_budget ?? 0) > 0
            ? window("monthly", null, budget.usage_percentage, budget.reset_at)
            : null;
    return { ...NOTHING, windows: kept([monthly]) };
}

/** How full a count is, from what was used or what is left. */
function filled(
    limit: number | null | undefined,
    used: number | null | undefined,
    left: number | null | undefined
): number | null {
    if (typeof limit !== "number" || limit <= 0) return null;
    if (typeof used === "number") return (used / limit) * 100;
    return typeof left === "number" ? ((limit - left) / limit) * 100 : null;
}

const glmSchema = z.object({
    data: z.object({
        level: text,
        planName: text,
        limits: z
            .array(
                loose(
                    z.object({
                        type: text,
                        unit: amount,
                        number: amount,
                        percentage: amount,
                        usage: amount,
                        currentValue: amount,
                        remaining: amount,
                        nextResetTime: z.unknown()
                    })
                )
            )
            .max(20)
    })
});

/** Z.AI numbers a window's unit (day, hour, minute, week): the minutes in each. */
const GLM_UNIT_MINUTES: Readonly<Record<number, number>> = { 1: 1440, 3: 60, 5: 1, 6: 10_080 };

/** The Z.AI and BigModel coding plans: `GET /api/monitor/usage/quota/limit`. */
export function parseGlmQuota(json: unknown): Parsed | null {
    const parsed = glmSchema.safeParse(json);
    if (!parsed.success) return null;
    const { limits, planName, level } = parsed.data.data;
    const windows = kept(
        limits.map((row) => {
            if (!row) return null;
            // `usage` is the whole allowance, `currentValue` what is spent of it.
            const used = filled(row.usage, row.currentValue, row.remaining) ?? row.percentage;
            if (row.type === "TIME_LIMIT")
                return window("monthly", shape.TOOLS_LABEL, used, row.nextResetTime);
            if (row.type !== "TOKENS_LIMIT" && row.type !== "CREDIT_LIMIT") return null;
            const minutes = (GLM_UNIT_MINUTES[row.unit ?? 0] ?? 0) * (row.number ?? 0);
            if (minutes <= 0) return null;
            return window(minutes < 1440 ? "session" : "weekly", null, used, row.nextResetTime);
        })
    );
    return { ...NOTHING, windows, plan: planName ?? level ?? null };
}

const kimiCount = z.object({
    limit: amount,
    used: amount,
    remaining: amount,
    resetTime: z.unknown()
});
const kimiSchema = z
    .object({
        usage: loose(kimiCount),
        limits: loose(
            z
                .array(
                    loose(
                        z.object({
                            window: loose(z.object({ duration: amount, timeUnit: text })),
                            detail: loose(kimiCount)
                        })
                    )
                )
                .max(20)
        )
    })
    .refine((value) => value.usage != null || value.limits != null);

/** Kimi Code: `GET /coding/v1/usages`. Its weekly count, on the plans that have
 *  one, and the 5-hour window. */
export function parseKimiUsage(json: unknown): Parsed | null {
    const parsed = kimiSchema.safeParse(json);
    if (!parsed.success) return null;
    const { usage, limits } = parsed.data;
    const session = limits?.find(
        (row) => row?.window?.timeUnit === "TIME_UNIT_MINUTE" && row.window.duration === 300
    )?.detail;
    const read = (
        kind: shape.PlanWindowKind,
        count: z.infer<typeof kimiCount> | null | undefined
    ) =>
        count
            ? window(kind, null, filled(count.limit, count.used, count.remaining), count.resetTime)
            : null;
    return { ...NOTHING, windows: kept([read("session", session), read("weekly", usage)]) };
}

// --------------------------------------------------------------- MiniMax

const miniMaxModel = z.object({
    model_name: text,
    end_time: z.unknown(),
    current_interval_total_count: amount,
    current_interval_usage_count: amount,
    current_interval_remaining_percent: amount,
    weekly_end_time: z.unknown(),
    current_weekly_total_count: amount,
    current_weekly_usage_count: amount,
    current_weekly_remaining_percent: amount
});
const miniMaxSchema = z.object({
    model_remains: z.array(loose(miniMaxModel)).max(50),
    current_subscribe_title: text
});
const miniMaxStatus = z.object({ base_resp: z.object({ status_code: z.number() }) });

/** MiniMax refuses inside a 200: what the code says, or null when it answered.
 *  1004 is a key it does not know; a pay-as-you-go key has no plan to read. */
export function miniMaxRefusal(json: unknown): "signed-out" | "no-access" | null {
    const parsed = miniMaxStatus.safeParse(json);
    const code = parsed.success ? parsed.data.base_resp.status_code : 0;
    return code === 0 ? null : code === 1004 ? "signed-out" : "no-access";
}

/** MiniMax's coding plan: `GET /v1/api/openplatform/coding_plan/remains`. Its
 *  `usage_count` is what is LEFT of the total, as the address says; some plans
 *  give no counts and a percentage left instead. */
export function parseMiniMaxRemains(json: unknown): Parsed | null {
    const parsed = miniMaxSchema.safeParse(json);
    if (!parsed.success) return null;
    const models = kept(parsed.data.model_remains);
    // The coding models' row; the others are for video, speech and music.
    const row =
        models.find((each) => /^(minimax-m|coding-plan|general)/i.test(each.model_name ?? "")) ??
        models[0];
    if (!row) return NOTHING;
    const used = (
        total: number | null | undefined,
        left: number | null | undefined,
        percentLeft: number | null | undefined
    ) =>
        total && total > 0 && left != null
            ? 100 - (left / total) * 100
            : percentLeft != null
              ? 100 - percentLeft
              : null;
    return {
        ...NOTHING,
        windows: kept([
            window(
                "session",
                null,
                used(
                    row.current_interval_total_count,
                    row.current_interval_usage_count,
                    row.current_interval_remaining_percent
                ),
                row.end_time
            ),
            window(
                "weekly",
                null,
                used(
                    row.current_weekly_total_count,
                    row.current_weekly_usage_count,
                    row.current_weekly_remaining_percent
                ),
                row.weekly_end_time
            )
        ]),
        plan: parsed.data.current_subscribe_title ?? null
    };
}
