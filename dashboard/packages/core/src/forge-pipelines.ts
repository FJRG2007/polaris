/**
 * Pipelines for repositories on any forge: what starts one, on which forge each
 * trigger exists, and whether a given event passes its filters. Pure, so the
 * whole decision is testable without a forge.
 */

import { z } from "zod";

export const FORGE_KINDS = ["github", "gitlab", "gitea", "forgejo", "bitbucket"] as const;
export type ForgeKind = (typeof FORGE_KINDS)[number];

/** The hosted address of each forge. */
export const FORGE_DEFAULT_URLS: Readonly<Record<ForgeKind, string>> = {
    github: "https://github.com",
    gitlab: "https://gitlab.com",
    gitea: "https://gitea.com",
    forgejo: "https://codeberg.org",
    bitbucket: "https://bitbucket.org"
};

/** Bitbucket Cloud is the only Bitbucket spoken; Data Center has another API. */
export function forgeAllowsOwnAddress(kind: ForgeKind): boolean {
    return kind !== "bitbucket";
}

/** A forge's base address in the one form it is stored in, or null. */
export function normalizeForgeUrl(input: string): string | null {
    let url: URL;
    try {
        url = new URL(input.trim().includes("://") ? input.trim() : `https://${input.trim()}`);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    // Link-local is where cloud metadata services answer; no forge lives there.
    if (/^169\.254\.|^\[fe80:/i.test(url.hostname)) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export const FORGE_TRIGGERS = [
    "all-pushes",
    "tag-pushes",
    "default-branch-pushes",
    "pr-default-tags",
    "pr-opened",
    "pr-opened-non-draft",
    "pr-merged",
    "pr-closed",
    "pr-ready",
    "pr-label",
    "pr-non-draft-pushes",
    "pr-comment",
    "merge-queue",
    "schedule",
    "api"
] as const;
export type ForgeTriggerType = (typeof FORGE_TRIGGERS)[number];

/** Triggers a forge's webhooks cannot tell apart, so they are not offered. */
const MISSING: Readonly<Record<ForgeKind, readonly ForgeTriggerType[]>> = {
    github: [],
    gitlab: ["merge-queue"],
    // No "ready for review" delivery and no merge queue.
    gitea: ["merge-queue", "pr-ready"],
    forgejo: ["merge-queue", "pr-ready"],
    // Bitbucket also has no pull request labels.
    bitbucket: ["merge-queue", "pr-ready", "pr-label"]
};

export function forgeTriggers(kind: ForgeKind): ForgeTriggerType[] {
    return FORGE_TRIGGERS.filter((trigger) => !MISSING[kind].includes(trigger));
}

export const DEFAULT_TRIGGER_PHRASE = "run-ci";

const patterns = z.array(z.string().trim().min(1).max(200)).max(50).default([]);

export const forgeTriggerSchema = z.object({
    type: z.enum(FORGE_TRIGGERS),
    branches: patterns,
    ignoreBranches: patterns,
    paths: patterns,
    ignorePaths: patterns,
    /** The label name or the comment body, for the two triggers that have one. */
    phrase: z.string().trim().max(100).optional(),
    /** Five cron fields in UTC, and the branch they run on. */
    cron: z.string().trim().max(100).optional(),
    branch: z.string().trim().max(200).optional()
});
export type ForgeTrigger = z.infer<typeof forgeTriggerSchema>;

export const forgeTriggersSchema = z.array(forgeTriggerSchema).min(1).max(20);

export type PullAction = "opened" | "pushed" | "ready" | "labeled" | "merged" | "closed";

export interface ForgePush {
    readonly kind: "push";
    readonly ref: { readonly type: "branch" | "tag"; readonly name: string };
    readonly sha: string;
    /** Changed files, or null when the delivery did not list all of them. */
    readonly files: readonly string[] | null;
    readonly actor: string;
}

export interface ForgePull {
    readonly kind: "pull";
    readonly action: PullAction;
    readonly number: number;
    readonly draft: boolean;
    /** Labels this delivery added, for the `labeled` action. */
    readonly labels: readonly string[];
    readonly baseBranch: string;
    readonly headBranch: string;
    readonly sha: string;
    readonly fork: boolean;
    readonly actor: string;
    readonly actorId: string;
    /** Changed files, filled in by the caller when a trigger filters on paths. */
    readonly files?: readonly string[] | null;
}

/** A comment names no commit: the caller reads the pull request before running. */
export interface ForgeComment {
    readonly kind: "comment";
    readonly number: number;
    readonly commentId: string;
    readonly body: string;
    readonly actor: string;
    readonly actorId: string;
}

export interface ForgeMergeQueue {
    readonly kind: "merge-queue";
    readonly ref: string;
    readonly baseBranch: string;
    readonly sha: string;
    readonly actor: string;
}

export type ForgeEvent = ForgePush | ForgePull | ForgeComment | ForgeMergeQueue;

/** `*` stays within a path segment, `**` crosses them; everything else is literal. */
export function globMatches(pattern: string, value: string): boolean {
    const source = pattern
        .split(/(\*\*\/|\*\*|\*|\?)/)
        .map((part) => {
            if (part === "**/") return "(?:.*/)?";
            if (part === "**") return ".*";
            if (part === "*") return "[^/]*";
            if (part === "?") return "[^/]";
            return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        })
        .join("");
    return new RegExp(`^${source}$`).test(value);
}

function passes(value: string, only: readonly string[], ignore: readonly string[]): boolean {
    if (ignore.some((pattern) => globMatches(pattern, value))) return false;
    return only.length === 0 || only.some((pattern) => globMatches(pattern, value));
}

/** An unknown file list passes: running once too often beats silently not running. */
function pathsPass(files: readonly string[] | null, trigger: ForgeTrigger): boolean {
    if (files === null || (trigger.paths.length === 0 && trigger.ignorePaths.length === 0))
        return true;
    return files.some((file) => passes(file, trigger.paths, trigger.ignorePaths));
}

const phraseOf = (trigger: ForgeTrigger): string => trigger.phrase || DEFAULT_TRIGGER_PHRASE;

function typeMatches(trigger: ForgeTrigger, event: ForgeEvent, defaultBranch: string): boolean {
    const type = trigger.type;
    if (event.kind === "merge-queue") return type === "merge-queue";
    if (event.kind === "comment")
        return type === "pr-comment" && event.body.trim() === phraseOf(trigger);
    if (event.kind === "push") {
        const tag = event.ref.type === "tag";
        const main = !tag && event.ref.name === defaultBranch;
        if (type === "all-pushes") return !tag;
        if (type === "tag-pushes") return tag;
        if (type === "default-branch-pushes") return main;
        return type === "pr-default-tags" && (tag || main);
    }
    const { action, draft } = event;
    switch (type) {
        case "pr-default-tags":
            return action === "opened" || action === "pushed";
        case "pr-opened":
            return action === "opened";
        case "pr-opened-non-draft":
            return action === "opened" && !draft;
        case "pr-merged":
            return action === "merged";
        case "pr-closed":
            return action === "merged" || action === "closed";
        case "pr-ready":
            return action === "ready";
        case "pr-label":
            return action === "labeled" && event.labels.includes(phraseOf(trigger));
        case "pr-non-draft-pushes":
            return action === "pushed" && !draft;
        default:
            return false;
    }
}

/** The branch or tag a trigger's branch filter is applied to. A pull request is
 *  filtered by the branch it merges into. */
function filteredRef(event: ForgeEvent): string | null {
    if (event.kind === "push") return event.ref.name;
    if (event.kind === "comment") return null;
    return event.baseBranch;
}

export function branchAllowed(trigger: ForgeTrigger, branch: string): boolean {
    return passes(branch, trigger.branches, trigger.ignoreBranches);
}

/** The first trigger this event starts, or null. One event is one run. */
export function matchTrigger(
    triggers: readonly ForgeTrigger[],
    event: ForgeEvent,
    defaultBranch: string
): ForgeTrigger | null {
    return (
        triggers.find((trigger) => {
            if (!typeMatches(trigger, event, defaultBranch)) return false;
            const ref = filteredRef(event);
            if (ref !== null && !passes(ref, trigger.branches, trigger.ignoreBranches))
                return false;
            return pathsPass(("files" in event && event.files) || null, trigger);
        }) ?? null
    );
}

export interface ForgeTrust {
    /** Whether the run may start at all. */
    readonly run: boolean;
    /** Whether it is given the pipeline's secrets. Never for code from a fork. */
    readonly secrets: boolean;
}

/**
 * What a pull request's code may do. A maintainer naming a fork's pull request
 * (a comment or a label, their write access already checked) lets it run;
 * nothing lets it read a secret.
 */
export function forgeTrust(input: {
    fork: boolean;
    allowForks: boolean;
    approvedByMaintainer: boolean;
}): ForgeTrust {
    if (!input.fork) return { run: true, secrets: true };
    return { run: input.allowForks || input.approvedByMaintainer, secrets: false };
}

/** Parts of a GitHub Actions workflow that do not work when Polaris runs it for
 *  a forge inside one contained machine. */
export const WORKFLOW_GAPS = [
    "services",
    "job-container",
    "container-action",
    "non-linux",
    "environment",
    "concurrency",
    "permissions",
    "oidc",
    "reusable-remote",
    "unreadable"
] as const;
export type WorkflowGap = (typeof WORKFLOW_GAPS)[number];

const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

export interface WorkflowReport {
    readonly gaps: WorkflowGap[];
    /** Every literal `runs-on` label, so each can be mapped to the machine. */
    readonly labels: string[];
}

/** Read a parsed workflow document for what will not run. */
export function inspectWorkflow(document: unknown): WorkflowReport {
    const root = record(document);
    const jobs = Object.values(record(root.jobs)).map(record);
    if (jobs.length === 0) return { gaps: ["unreadable"], labels: [] };
    const gaps = new Set<WorkflowGap>();
    const labels = new Set<string>();
    if (root.concurrency !== undefined) gaps.add("concurrency");
    for (const holder of [root, ...jobs]) {
        if (holder.permissions !== undefined) gaps.add("permissions");
        if (record(holder.permissions)["id-token"] === "write") gaps.add("oidc");
    }
    for (const job of jobs) {
        if (job.services !== undefined) gaps.add("services");
        if (job.container !== undefined) gaps.add("job-container");
        if (job.environment !== undefined) gaps.add("environment");
        if (job.concurrency !== undefined) gaps.add("concurrency");
        if (typeof job.uses === "string" && !job.uses.startsWith("./"))
            gaps.add("reusable-remote");
        for (const label of [job["runs-on"]].flat()) {
            if (typeof label !== "string" || label.includes("${{")) continue;
            if (/^(windows|macos)-/i.test(label)) gaps.add("non-linux");
            else if (/^[A-Za-z0-9._-]{1,100}$/.test(label)) labels.add(label);
        }
        const steps = Array.isArray(job.steps) ? job.steps.map(record) : [];
        if (steps.some((step) => String(step.uses ?? "").startsWith("docker://")))
            gaps.add("container-action");
    }
    return { gaps: WORKFLOW_GAPS.filter((gap) => gaps.has(gap)), labels: [...labels] };
}
