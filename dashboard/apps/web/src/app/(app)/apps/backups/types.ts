/**
 * The shapes the console's routes answer with.
 *
 * Declared here rather than imported from the service, because the client
 * bundles these and the service reaches Prisma, storage drivers and container
 * ports - importing its types would drag its module graph into the browser.
 */

import type { JobProgressView } from "@/lib/backups/progress";

export interface ResourceRow {
    id: string;
    kind: string;
    kindLabel: string;
    name: string;
    status: string;
    planId: string | null;
    planName: string | null;
    lastBackupAt: string | null;
    lastStatus: string | null;
    lastError: string | null;
    nextDueAt: string | null;
    copyCount: number;
    /** Every kept copy together. */
    sizeBytes: number;
    /** The newest kept copy alone, or null with none. */
    lastSizeBytes: number | null;
    destinations: string[];
    canRestore: boolean;
    /** What putting a copy back does, worded by the app whose kind it is. */
    restoreNote?: string | null;
}

export interface PlanSummary {
    id: string;
    name: string;
    every: string;
    keepLast: number;
    keepDays: number;
    maxBytes: number;
    notifyOnFailure: boolean;
    destinationIds: string[];
    destinationNames: string[];
    usedBy: number;
    /** Shared with this administrator by its owner: read, never changed or used. */
    shared: boolean;
}

export interface DestinationSummary {
    id: string;
    name: string;
    kind: string;
    basePath: string;
    isDefault: boolean;
    status: string;
    lastError: string | null;
    lastCheckedAt: string | null;
    /** The connection or server behind it, when there is one. */
    via: string | null;
    viaKind: string | null;
    copyCount: number;
    /** The copies that are there whole, which are the ones a move takes. */
    movableCount: number;
    usedByPlans: number;
    storedBytes: number;
}

export interface BackupOverview {
    summary: {
        protectedCount: number;
        copyCount: number;
        storedBytes: number;
        failedRecently: number;
        destinationsDown: number;
    };
    plans: PlanSummary[];
    destinations: DestinationSummary[];
}

export interface CopyRow {
    id: string;
    destinationId: string;
    destinationName: string;
    status: string;
    error: string | null;
    sizeBytes: number;
    /** Written sealed under a backup key, rather than in the clear. */
    sealed: boolean;
    downloadable: boolean;
    destinationKind: string;
}

/** What the copies table is cut by: the status filter and the order. */
export interface PointCut {
    status: "all" | "restorable" | "partial" | "failed" | "kept";
    sort: "takenAt" | "sizeBytes" | "expiresAt";
    direction: "asc" | "desc";
}

export interface PointRow {
    id: string;
    takenAt: string;
    expiresAt: string | null;
    status: string;
    sizeBytes: number;
    error: string | null;
    restorable: boolean;
    busy: boolean;
    copies: CopyRow[];
}

export interface JobRow {
    id: string;
    type: string;
    trigger: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    error: string | null;
    resourceId?: string | null;
    resourceName?: string | null;
    bytes?: number;
    /** What a run says about itself while it runs; null for one that never did. */
    progress?: JobProgressView | null;
}

export interface ResourceDetail {
    resource: ResourceRow;
    jobs: JobRow[];
}

export interface DiscoveredCandidate {
    kind: string;
    kindLabel: string;
    summary: string;
    selector: string;
    name: string;
    context?: string;
    target: Record<string, unknown>;
}
