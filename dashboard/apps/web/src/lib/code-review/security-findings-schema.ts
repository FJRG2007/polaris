/**
 * The values and shapes of security findings, shared by the server and the
 * screen. The run's vocabulary is the agent runtime's
 * (`packages/agent-runtime/utils/securityFindings.ts`); a test holds the two
 * to the same values.
 */

import { z } from "zod";

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export const CATEGORIES = [
    "access-control",
    "authentication",
    "injection",
    "xss",
    "ssrf",
    "path-traversal",
    "business-logic",
    "info-disclosure",
    "secrets",
    "cryptography",
    "deserialization",
    "dependency",
    "configuration",
    "malicious-code",
    "other"
] as const;
export const REACHABILITY = ["external", "internal", "none"] as const;
export const EXPLOITABILITY = ["easy", "difficult"] as const;
export const RISK_LEVELS = ["low", "moderate", "high"] as const;
export const EXPOSURES = ["public", "authenticated", "internal"] as const;
export const STATUSES = ["open", "fixed", "dismissed"] as const;
export const DISMISS_REASONS = [
    "false_positive",
    "accepted_risk",
    "used_in_tests",
    "wont_fix"
] as const;
export const EVENT_KINDS = ["found", "seen", "fixed", "reopened", "dismissed"] as const;

export type Severity = (typeof SEVERITIES)[number];
export type Category = (typeof CATEGORIES)[number];
export type Reachability = (typeof REACHABILITY)[number];
export type Exploitability = (typeof EXPLOITABILITY)[number];
export type RiskLevel = (typeof RISK_LEVELS)[number];
export type Exposure = (typeof EXPOSURES)[number];
export type FindingStatus = (typeof STATUSES)[number];
export type DismissReason = (typeof DISMISS_REASONS)[number];
export type EventKind = (typeof EVENT_KINDS)[number];

/** 4 for critical down to 1 for low, so the database can sort by it. */
export const severityRank = (severity: Severity): number =>
    SEVERITIES.length - SEVERITIES.indexOf(severity);

export const SURFACE_MOST = 200;
const LIST_MOST = 20;

/** Long text is cut rather than refused: one verbose field must not lose a scan. */
const text = (most: number) =>
    z
        .string()
        .trim()
        .min(1)
        .transform((value) => value.slice(0, most));

const repoPath = z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
        (path) =>
            !path.startsWith("/") &&
            !/^[A-Za-z]:/.test(path) &&
            !path.split(/[\\/]/).includes("..") &&
            !/[\u0000-\u001f]/.test(path)
    );

const line = z.number().int().positive().max(10_000_000);

const names = z
    .array(text(200))
    .default([])
    .transform((list) => list.slice(0, LIST_MOST));

export const findingSchema = z.object({
    title: text(200),
    explanation: text(8000),
    category: z.enum(CATEGORIES),
    severity: z.enum(SEVERITIES),
    reachability: z.enum(REACHABILITY),
    exploitability: z.enum(EXPLOITABILITY),
    cwe: z.number().int().positive().max(100_000).optional(),
    path: repoPath,
    line,
    quote_hash: z.string().regex(/^[0-9a-f]{64}$/),
    attack_path: z
        .array(z.object({ path: repoPath, line, note: z.string().max(2000).optional() }))
        .default([])
        .transform((list) => list.slice(0, LIST_MOST)),
    blast_radius: z.object({
        dependencies: names,
        consumers: names,
        tests: names,
        sensitive_paths: names
    }),
    suggested_fix: text(8000).optional(),
    fix_prompt: text(4000),
    verification: z.object({ verdict: z.literal("confirmed"), evidence: text(4000) })
});
export type ReportedFinding = z.infer<typeof findingSchema>;

export const reportSchema = z.object({
    risk: z.object({ level: z.enum(RISK_LEVELS), reason: text(600) }),
    findings: z.array(findingSchema).max(25),
    resolved: z
        .array(z.object({ id: z.string().uuid(), evidence: text(1000) }))
        .max(100)
        .default([]),
    attack_surface: z
        .array(
            z.object({
                kind: text(60),
                name: text(200),
                path: repoPath,
                line: line.optional(),
                exposure: z.enum(EXPOSURES)
            })
        )
        .max(1000)
        .default([]),
    head_sha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .nullable()
        .optional(),
    complete: z.boolean().default(false)
});
export type SecurityReport = z.infer<typeof reportSchema>;

export const findingFiltersSchema = z
    .object({
        repoId: z.string().uuid().nullable(),
        severity: z.enum(SEVERITIES).nullable(),
        category: z.enum(CATEGORIES).nullable(),
        reachability: z.enum(REACHABILITY).nullable(),
        status: z.enum(STATUSES).nullable(),
        /** `rank:id` of the last row already shown. */
        cursor: z
            .string()
            .regex(/^[1-4]:[0-9a-f-]{36}$/)
            .nullable()
    })
    .strict();
export type FindingFilters = z.infer<typeof findingFiltersSchema>;

export const dismissSchema = z
    .object({
        findingId: z.string().uuid(),
        reason: z.enum(DISMISS_REASONS),
        note: z.string().trim().max(1000)
    })
    .strict();
