/**
 * Compute a queued job can run on besides the pool's own machine, and the groups
 * that decide which one takes it.
 *
 * A repository only ever targets Polaris' own `runs-on` label. For each queued
 * job Polaris registers a one-job runner with GitHub and boots it on a member of
 * the group: the pool's machine, or an account at a CI provider. The group's
 * shape and its modes follow Polar's model groups: an ordered member list,
 * walked by fallback or rotation, passing over whatever is cooling down or has
 * spent its month.
 *
 * Client-safe and pure.
 */

import { z } from "zod";

export const CI_PROVIDERS = ["circleci", "buildkite"] as const;
export type CiProvider = (typeof CI_PROVIDERS)[number];

/** Names of the services, which are not translated. */
export const CI_PROVIDER_NAMES: Record<CiProvider, string> = { circleci: "CircleCI", buildkite: "Buildkite" };

/** GitHub's own hosted machines as a group member. Polaris never boots a runner
 *  there: the pick step sends the job to them when its turn comes. */
export type CiAccountProvider = CiProvider | "github" | "cloud";

/** `fallback`: in the order written. `rotation`: take turns. `balance`: whoever
 *  is running the fewest jobs right now. */
export const CI_GROUP_MODES = ["fallback", "rotation", "balance"] as const;
export type CiGroupMode = (typeof CI_GROUP_MODES)[number];

export const CI_GROUPS_MOST = 20;
export const CI_GROUP_MEMBERS_MOST = 100;
/** A bound on what one screen or pass reads, not a cap on linking accounts. */
export const CI_BACKENDS_MOST = 500;
export const CI_MINUTES_MOST = 1_000_000;

/** A backend's own concurrency ceiling, so a burst of queued jobs cannot spend a
 *  month of minutes at once. */
export const CI_BACKEND_CONCURRENT_MOST = 30;

const repoName = z
    .string()
    .trim()
    .max(140)
    .regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
const slugPart = z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._-]+$/);

export const CIRCLECI_RESOURCE_CLASSES = ["medium", "large", "xlarge", "2xlarge", "arm.medium", "arm.large"] as const;

export const circleciConfigSchema = z
    .object({
        /** As CircleCI shows it: `circleci/<org id>/<project id>` or `gh/owner/repo`. */
        projectSlug: z
            .string()
            .trim()
            .max(200)
            .regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/),
        /** The repository Polaris writes the CircleCI configuration into. */
        repo: repoName,
        branch: slugPart.default("main"),
        resourceClass: z.enum(CIRCLECI_RESOURCE_CLASSES).default("medium"),
        /** Read from CircleCI during setup. */
        definitionId: z.string().uuid().optional()
    })
    .strict();
export type CircleciConfig = z.infer<typeof circleciConfigSchema>;

export const buildkiteConfigSchema = z
    .object({
        organization: slugPart,
        clusterId: z.string().uuid(),
        /** The hosted queue the jobs go to. */
        queue: slugPart,
        /** A repository Buildkite can check out. Nothing is read from it. */
        repo: repoName,
        arch: z.enum(["x64", "arm64"]).default("x64"),
        /** Written during setup. */
        pipeline: slugPart.optional()
    })
    .strict();
export type BuildkiteConfig = z.infer<typeof buildkiteConfigSchema>;

export type CiBackendConfig = CircleciConfig | BuildkiteConfig;

/**
 * A cloud account as a group member: Polaris rents one virtual machine for one
 * job and destroys it. Every limit has a default, so an account saved with only
 * its region is already bounded in number, lifetime and money.
 */
export const CLOUD_VM_DEFAULTS = {
    maxVms: 2,
    lifetimeMinutes: 120,
    /** In the currency the provider prices in. */
    spendCap: 10,
    monthlyMinutes: 3000,
    cpus: 2,
    memoryGb: 4
} as const;
export const CLOUD_VMS_MOST = 20;
export const CLOUD_LIFETIME_MOST = 360;
export const CLOUD_LIFETIME_LEAST = 15;

export const cloudRunnerConfigSchema = z
    .object({
        region: z.string().trim().min(1).max(100),
        /** Empty is the cheapest size that fits the pool's labels. */
        size: z.string().trim().max(100).default(""),
        maxVms: z.coerce.number().int().min(1).max(CLOUD_VMS_MOST).default(CLOUD_VM_DEFAULTS.maxVms),
        lifetimeMinutes: z.coerce
            .number()
            .int()
            .min(CLOUD_LIFETIME_LEAST)
            .max(CLOUD_LIFETIME_MOST)
            .default(CLOUD_VM_DEFAULTS.lifetimeMinutes),
        spendCap: z.coerce.number().positive().max(100_000).default(CLOUD_VM_DEFAULTS.spendCap)
    })
    .strict();
export type CloudRunnerConfig = z.infer<typeof cloudRunnerConfigSchema>;

/** The least machine a pool's labels ask for: `4cpu` and `16gb` as a whole part
 *  of a label (`polaris-4cpu`), else the default. */
export function cloudMinimum(labels: readonly string[]): { cpus: number; memoryGb: number } {
    const most = (unit: string, fallback: number) => {
        const found = labels.flatMap((label) => {
            const match = new RegExp(`(?:^|-)(\\d{1,3})${unit}(?:$|-)`, "i").exec(label);
            return match ? [Number(match[1])] : [];
        });
        return found.length > 0 ? Math.max(...found) : fallback;
    };
    return { cpus: most("cpu", CLOUD_VM_DEFAULTS.cpus), memoryGb: most("gb", CLOUD_VM_DEFAULTS.memoryGb) };
}

export interface CloudSize {
    readonly id: string;
    readonly cpus?: number;
    readonly memoryGb?: number;
    readonly arm?: boolean;
    readonly priceHourly: number | null;
}

/** The cheapest x64 size with at least this much; among unpriced ones, the
 *  smallest. */
export function cheapestSize<T extends CloudSize>(
    sizes: readonly T[],
    least: { cpus: number; memoryGb: number }
): T | null {
    const fits = sizes.filter(
        (size) => !size.arm && (size.cpus ?? 0) >= least.cpus && (size.memoryGb ?? 0) >= least.memoryGb
    );
    const price = (size: T) => size.priceHourly ?? Number.MAX_SAFE_INTEGER;
    fits.sort((a, b) => price(a) - price(b) || a.cpus! - b.cpus! || a.memoryGb! - b.memoryGb!);
    return fits[0] ?? null;
}

/** What one VM costs at most: every started hour in full, which is how the
 *  dearest providers bill. */
export function vmCost(hourly: number, from: number, to: number): number {
    return hourly * Math.max(1, Math.ceil((to - from) / 3_600_000));
}

export function parseBackendConfig(provider: CiProvider, value: unknown): CiBackendConfig | null {
    const schema = provider === "circleci" ? circleciConfigSchema : buildkiteConfigSchema;
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

export const ciMemberSchema = z.union([
    z.object({ kind: z.literal("own") }).strict(),
    z.object({ kind: z.literal("backend"), id: z.string().uuid() }).strict()
]);
export type CiGroupMember = z.infer<typeof ciMemberSchema>;

export function memberKey(member: CiGroupMember): string {
    return member.kind === "own" ? "own" : member.id;
}

export const ciMembersSchema = z
    .array(ciMemberSchema)
    .min(1)
    .max(CI_GROUP_MEMBERS_MOST)
    .superRefine((list, context) => {
        const seen = new Set<string>();
        list.forEach((member, index) => {
            const key = memberKey(member);
            if (seen.has(key)) context.addIssue({ code: "custom", path: [index], message: "member" });
            seen.add(key);
        });
    });

export const ciGroupInputSchema = z
    .object({
        name: z.string().trim().min(1).max(40),
        mode: z.enum(CI_GROUP_MODES),
        members: ciMembersSchema
    })
    .strict();
export type CiGroupInput = z.infer<typeof ciGroupInputSchema>;

/** What is known about one member at the moment a job has to be placed. */
export interface CiMemberState {
    readonly member: CiGroupMember;
    /** Set up and able to take a job at all. */
    readonly ready: boolean;
    readonly inFlight: number;
    /** The most it may run at once. */
    readonly capacity: number;
    readonly minutesUsed: number;
    /** Null is no monthly limit. */
    readonly monthlyMinutes: number | null;
    /** A spending cap leaves no room for one more. */
    readonly capped?: boolean;
    /** Epoch milliseconds it is passed over until, or null. */
    readonly cooldownUntil: number | null;
}

export type CiSkipReason = "setup" | "cooldown" | "quota" | "full";

export function skipReason(state: CiMemberState, now: number): CiSkipReason | null {
    if (!state.ready) return "setup";
    if (state.cooldownUntil !== null && state.cooldownUntil > now) return "cooldown";
    if (state.capped) return "quota";
    if (state.monthlyMinutes !== null && state.minutesUsed >= state.monthlyMinutes) return "quota";
    if (state.inFlight >= state.capacity) return "full";
    return null;
}

/** The members that can take a job now, best first. `turn` is how many jobs the
 *  group has placed, which is what rotation turns on. */
export function orderMembers(
    mode: CiGroupMode,
    states: readonly CiMemberState[],
    turn: number,
    now: number
): CiMemberState[] {
    let list = [...states];
    if (mode === "rotation" && list.length > 0) {
        const at = turn % list.length;
        list = [...list.slice(at), ...list.slice(0, at)];
    }
    // Sorting is stable, so members running as much as each other keep the
    // written order.
    if (mode === "balance") list.sort((a, b) => a.inFlight - b.inFlight);
    return list.filter((state) => skipReason(state, now) === null);
}

/** Why a provider did not take or keep a job. */
export const CI_FAILURES = ["credentials", "quota", "rate", "outage", "start", "setup"] as const;
export type CiFailure = (typeof CI_FAILURES)[number];

/** A provider's answer, read as a reason. `text` is its own error message. */
export function classifyCiFailure(status: number | null, text: string): CiFailure {
    if (status === 402 || /credit|quota|minutes|payment|billing|plan limit|usage limit/i.test(text)) return "quota";
    if (status === 401 || status === 403) return "credentials";
    if (status === 429) return "rate";
    if (status === null || status >= 500) return "outage";
    return "setup";
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long a backend is passed over after a failure. */
export function cooldownUntil(failure: CiFailure, now: number): number {
    if (failure === "quota") {
        const date = new Date(now);
        // Asked again daily rather than trusted to the month's end: a plan can be
        // topped up, and the billing cycle is the account's, not the calendar's.
        return Math.min(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1), now + DAY);
    }
    const minutes = { credentials: 60, rate: 2, outage: 5, start: 10, setup: 60 }[failure];
    return now + minutes * MINUTE;
}

/** How long a GitHub-hosted job waits before GitHub counts as starved. */
export const CI_HOSTED_STARVED_MS = 10 * 60_000;

/** The GitHub accounts that can speak for a repository: the one that owns it,
 *  which is who pays for its hosted minutes, or all of them when none does. */
export function hostedPayers<T extends { login: string }>(accounts: readonly T[], repoOwner: string): T[] {
    const own = accounts.filter((account) => account.login.toLowerCase() === repoOwner.toLowerCase());
    return own.length > 0 ? own : [...accounts];
}
