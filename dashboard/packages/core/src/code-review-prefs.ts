/**
 * The simple face of the review settings: the three choices the Code review
 * page in Polar offers, and how each maps onto the tiered settings underneath.
 *
 * Nothing here is stored on its own. "Automatic review" is the tier's
 * `pullRequests` switch, "Review trigger" is `incremental` plus `pushMode`, and
 * "Exhaustive review" is the `assertive` profile - so a configuration saved
 * before this page existed reads back as the same choice, and saving one here
 * changes exactly the fields the detailed settings already show.
 *
 * Also the pure half of "Smart detect": whether a push changed enough to be
 * worth another review.
 */

import { z } from "zod";
import { branchMatches, type ResolvedReview, type ReviewSettings } from "./review.js";

/** When a pull request is reviewed on its own. */
export const REVIEW_TRIGGERS = ["open", "push", "smart"] as const;
export type ReviewTrigger = (typeof REVIEW_TRIGGERS)[number];

/** The code hosts the Code review page lists repositories from. */
export const CODE_REVIEW_PROVIDERS = ["github", "gitlab"] as const;
export type CodeReviewProvider = (typeof CODE_REVIEW_PROVIDERS)[number];

/** A person's own review defaults, as the page sends them. */
export const codeReviewPreferencesSchema = z
    .object({
        autoReview: z.boolean(),
        trigger: z.enum(REVIEW_TRIGGERS),
        exhaustive: z.boolean()
    })
    .strict();
export type CodeReviewPreferences = z.infer<typeof codeReviewPreferencesSchema>;

/** One page of a provider's repositories: what was typed, and where the last page ended. */
export const codeReviewRepoQuerySchema = z
    .object({
        provider: z.enum(CODE_REVIEW_PROVIDERS),
        search: z.string().trim().max(100).default(""),
        cursor: z.string().trim().max(40).nullable().default(null)
    })
    .strict();
export type CodeReviewRepoQuery = z.infer<typeof codeReviewRepoQuerySchema>;

/** A repository's name as either host writes it: `owner/name` on GitHub, the
 *  whole project path (nested groups included) on GitLab. */
const repoPathSchema = z
    .string()
    .trim()
    .min(3)
    .max(255)
    .regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/, "Pick a repository")
    .refine(
        (value) => value.split("/").every((part) => part !== "." && part !== ".."),
        "Pick a repository"
    );

/** Turning review on or off for one repository. */
export const codeReviewRepoToggleSchema = z
    .object({
        provider: z.enum(CODE_REVIEW_PROVIDERS),
        fullName: repoPathSchema,
        /** GitLab's numeric project id; GitHub repositories are named only. */
        projectId: z.number().int().positive().nullable().default(null),
        isPrivate: z.boolean(),
        enabled: z.boolean()
    })
    .strict()
    .refine((value) => value.provider !== "gitlab" || value.projectId !== null, {
        message: "Pick a repository",
        path: ["projectId"]
    });
export type CodeReviewRepoToggle = z.infer<typeof codeReviewRepoToggleSchema>;

/** The trigger a resolved tier amounts to. Pure. */
export function reviewTriggerOf(
    settings: Pick<ResolvedReview, "incremental" | "pushMode">
): ReviewTrigger {
    if (!settings.incremental) return "open";
    return settings.pushMode === "smart" ? "smart" : "push";
}

/** The fields a trigger writes on a tier. Pure. */
export function reviewTriggerSettings(
    trigger: ReviewTrigger
): Pick<ReviewSettings, "incremental" | "pushMode"> {
    if (trigger === "open") return { incremental: false, pushMode: null };
    return { incremental: true, pushMode: trigger === "smart" ? "smart" : "all" };
}

/** The preferences a person's tier resolves to, given what it falls back to. Pure. */
export function codeReviewPreferencesOf(
    review: ResolvedReview,
    pullRequests: boolean
): CodeReviewPreferences {
    return {
        autoReview: pullRequests,
        trigger: reviewTriggerOf(review),
        exhaustive: review.profile === "assertive"
    };
}

/** Whether two sets of preferences say the same thing, so an unchanged save is skipped. Pure. */
export function samePreferences(a: CodeReviewPreferences, b: CodeReviewPreferences): boolean {
    return (
        a.autoReview === b.autoReview && a.trigger === b.trigger && a.exhaustive === b.exhaustive
    );
}

/**
 * A tier's review settings with the page's choices laid over them, every other
 * field left exactly as it was. Pure.
 */
export function withCodeReviewPreferences(
    own: ReviewSettings,
    prefs: Pick<CodeReviewPreferences, "trigger" | "exhaustive">
): ReviewSettings {
    return {
        ...own,
        ...reviewTriggerSettings(prefs.trigger),
        profile: prefs.exhaustive
            ? "assertive"
            : own.profile === "assertive"
              ? "default"
              : own.profile
    };
}

/** One file a push changed, as GitHub's compare and GitLab's diff report it. */
export interface PushedFile {
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
    /** added | removed | modified | renamed, or anything else a host says. */
    readonly status: string;
}

/** Changed lines below which a push of ordinary code is left for the next one. */
export const SMART_PUSH_MIN_LINES = 20;

/** Files a push may touch without being worth a review: lockfiles, docs, build output. */
const NOISE = [
    "**/*.lock",
    "**/package-lock.json",
    "**/pnpm-lock.yaml",
    "**/yarn.lock",
    "**/Cargo.lock",
    "**/go.sum",
    "**/*.md",
    "**/*.mdx",
    "**/*.txt",
    "**/*.snap",
    "**/*.min.js",
    "**/*.map",
    "**/dist/**",
    "**/build/**",
    "docs/**",
    "**/CHANGELOG*"
];

/** Paths where a one-line change still deserves a look. */
const SENSITIVE = [
    "**/*auth*",
    "**/*security*",
    "**/*permission*",
    "**/*secret*",
    "**/*crypto*",
    "**/migrations/**",
    "**/*.sql",
    "**/Dockerfile*",
    ".github/workflows/**",
    ".gitlab-ci.yml",
    "**/package.json",
    "**/*.prisma"
];

/**
 * Whether a path matches one of the globs. A leading double star and slash is
 * tried at every directory boundary, because `branchMatches` remembers only the last star it
 * passed and so cannot carry a leading `**` across a later `*`.
 */
export function pathMatchesAny(globs: readonly string[], path: string): boolean {
    const lower = path.toLowerCase();
    const suffixes = [
        lower,
        ...[...lower.matchAll(/\//g)].map((match) => lower.slice((match.index ?? 0) + 1))
    ];
    return globs.some((glob) => {
        const pattern = glob.trim().toLowerCase();
        if (!pattern.startsWith("**/")) return branchMatches(pattern, lower);
        const rest = pattern.slice(3);
        return suffixes.some((suffix) => branchMatches(rest, suffix));
    });
}

/**
 * Smart detect, experimental: whether a push to a reviewed pull request changed
 * enough to be reviewed again. Lockfiles, docs, build output and whatever the
 * review already leaves out (`pathFilters`) never count; a sensitive path, a
 * file added, removed or renamed, or at least `SMART_PUSH_MIN_LINES` changed
 * lines does. A push whose file list the host cut short is reviewed, because
 * what it left out cannot be judged. Pure.
 */
export function pushWorthReview(
    files: readonly PushedFile[],
    pathFilters: readonly string[],
    truncated = false
): boolean {
    if (truncated) return true;
    const counted = files.filter(
        (file) => !pathMatchesAny(NOISE, file.path) && !pathMatchesAny(pathFilters, file.path)
    );
    if (counted.length === 0) return false;
    if (counted.some((file) => pathMatchesAny(SENSITIVE, file.path))) return true;
    if (
        counted.some(
            (file) =>
                file.status === "added" || file.status === "removed" || file.status === "renamed"
        )
    )
        return true;
    const lines = counted.reduce((sum, file) => sum + file.additions + file.deletions, 0);
    return lines >= SMART_PUSH_MIN_LINES;
}
