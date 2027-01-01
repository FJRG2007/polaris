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

export const CI_PROVIDERS = ["circleci", "buildkite", "groundbox"] as const;
export type CiProvider = (typeof CI_PROVIDERS)[number];

/** Names of the services, which are not translated. */
export const CI_PROVIDER_NAMES: Record<CiProvider, string> = {
    circleci: "CircleCI",
    buildkite: "Buildkite",
    groundbox: "Groundbox"
};

/** GitHub's own hosted machines as a group member. Polaris never boots a runner
 *  there: the pick step sends the job to them when its turn comes. */
export type CiAccountProvider = CiProvider | "github";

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

export const GROUNDBOX_PLATFORMS = ["linux", "arm64", "macos", "windows"] as const;
export type GroundboxPlatform = (typeof GROUNDBOX_PLATFORMS)[number];

/** The vCPU sizes Groundbox sells on each system. */
export const GROUNDBOX_SIZES: Record<GroundboxPlatform, readonly number[]> = {
    linux: [2, 4, 8, 16, 32],
    arm64: [2, 4, 8, 16, 32],
    macos: [6, 12],
    windows: [2, 4, 8, 16]
};
export const GROUNDBOX_MINUTES_MOST = 360;

export const groundboxConfigSchema = z
    .object({
        platform: z.enum(GROUNDBOX_PLATFORMS).default("linux"),
        vcpus: z.coerce.number().int(),
        /** The longest one job may hold the machine. GitHub does not say a job's
         *  own timeout before it runs, so it is set here. */
        maxMinutes: z.coerce.number().int().min(1).max(GROUNDBOX_MINUTES_MOST).default(GROUNDBOX_MINUTES_MOST)
    })
    .strict()
    .refine((value) => GROUNDBOX_SIZES[value.platform].includes(value.vcpus), { path: ["vcpus"] });
export type GroundboxConfig = z.infer<typeof groundboxConfigSchema>;

export type CiBackendConfig = CircleciConfig | BuildkiteConfig | GroundboxConfig;

export function parseBackendConfig(provider: CiProvider, value: unknown): CiBackendConfig | null {
    const schema = {
        circleci: circleciConfigSchema,
        buildkite: buildkiteConfigSchema,
        groundbox: groundboxConfigSchema
    }[provider];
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
    /** Epoch milliseconds it is passed over until, or null. */
    readonly cooldownUntil: number | null;
}

export type CiSkipReason = "setup" | "cooldown" | "quota" | "full";

export function skipReason(state: CiMemberState, now: number): CiSkipReason | null {
    if (!state.ready) return "setup";
    if (state.cooldownUntil !== null && state.cooldownUntil > now) return "cooldown";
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
export const CI_FAILURES = ["credentials", "quota", "rate", "outage", "start", "setup", "plan", "platform", "size", "closed"] as const;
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
    const waits: Record<CiFailure, number> = {
        credentials: 60,
        quota: 24 * 60,
        rate: 2,
        outage: 5,
        start: 10,
        setup: 60,
        plan: 60,
        platform: 60,
        size: 60,
        closed: 60
    };
    const minutes = waits[failure];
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
