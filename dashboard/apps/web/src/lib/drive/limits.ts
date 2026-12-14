/**
 * Drive limits: what they are, where each one comes from, and whether an upload
 * fits. Pure, so the precedence and the arithmetic are asserted in tests and a
 * client form validates with the same schemas the server does.
 *
 * A limit is a number of bytes or null for unlimited. The instance has
 * defaults; a user, a group, a role or an organization can override any of
 * them. Resolving a user's limits walks user > group > role > org > default
 * and takes the first level that says anything about that limit. Where a user
 * sits in several groups (or roles, or organizations) with an override, the
 * most generous of that level wins: belonging to one more group never takes
 * room away.
 *
 * The defaults in code are what Drive did before any of this existed: no
 * storage cap, no per-file cap, and the 2 GiB Quick send has always allowed. An
 * install where nobody touches these settings behaves exactly as before.
 */

import { z } from "zod";

export const DRIVE_LIMIT_KEYS = ["storageBytes", "maxFileBytes", "transferBytes"] as const;
export type DriveLimitKey = (typeof DRIVE_LIMIT_KEYS)[number];

/** A resolved value: bytes, or null for unlimited. */
export type LimitValue = number | null;
export type DriveLimits = Record<DriveLimitKey, LimitValue>;
/** What one level says: a key that is absent inherits. */
export type DriveLimitLayer = Partial<DriveLimits>;

export const DRIVE_LIMIT_SCOPES = ["user", "group", "role", "org"] as const;
export type DriveLimitScope = (typeof DRIVE_LIMIT_SCOPES)[number];

/** Where a resolved limit came from, for the screens. */
export type LimitSource = DriveLimitScope | "default";

/** Quick send's cap before it became a setting. */
export const DEFAULT_TRANSFER_BYTES = 2 * 1024 * 1024 * 1024;

export const DEFAULT_DRIVE_LIMITS: DriveLimits = {
    storageBytes: null,
    maxFileBytes: null,
    transferBytes: DEFAULT_TRANSFER_BYTES
};

/** The largest cap that can be typed: 1 PiB, well past any disk, inside a
 *  double's exact integers. */
export const MAX_LIMIT_BYTES = 2 ** 50;

const limitValueSchema = z
    .number({ message: "limits.issues.number" })
    .int("limits.issues.whole")
    .min(1, "limits.issues.tooSmall")
    .max(MAX_LIMIT_BYTES, "limits.issues.tooLarge")
    .nullable();

/** One level as stored and as a form sends it. Unknown keys are refused. */
export const driveLimitLayerSchema = z
    .object({
        storageBytes: limitValueSchema.optional(),
        maxFileBytes: limitValueSchema.optional(),
        transferBytes: limitValueSchema.optional()
    })
    .strict();

export const driveLimitOverrideInputSchema = z
    .object({
        scope: z.enum(DRIVE_LIMIT_SCOPES),
        subjectId: z.string().uuid(),
        limits: driveLimitLayerSchema
    })
    .strict();

export type DriveLimitOverrideInput = z.infer<typeof driveLimitOverrideInputSchema>;

/** A stored level, or nothing when it cannot be read: a malformed row inherits
 *  rather than locking anybody out or letting them past a cap. */
export function parseLayer(raw: string | null | undefined): DriveLimitLayer {
    if (!raw) return {};
    try {
        const parsed = driveLimitLayerSchema.safeParse(JSON.parse(raw));
        return parsed.success ? stripUndefined(parsed.data) : {};
    } catch {
        return {};
    }
}

function stripUndefined(layer: DriveLimitLayer): DriveLimitLayer {
    const out: DriveLimitLayer = {};
    for (const key of DRIVE_LIMIT_KEYS) if (layer[key] !== undefined) out[key] = layer[key];
    return out;
}

/** The more generous of two values: unlimited beats any number. */
function generous(
    left: LimitValue | undefined,
    right: LimitValue | undefined
): LimitValue | undefined {
    if (left === undefined) return right;
    if (right === undefined) return left;
    if (left === null || right === null) return null;
    return Math.max(left, right);
}

/** Several overrides of one level (a user's groups), merged most generously. */
export function mergeLevel(layers: readonly DriveLimitLayer[]): DriveLimitLayer {
    const out: DriveLimitLayer = {};
    for (const key of DRIVE_LIMIT_KEYS) {
        let value: LimitValue | undefined;
        for (const layer of layers) value = generous(value, layer[key]);
        if (value !== undefined) out[key] = value;
    }
    return out;
}

export interface ResolvedLimits {
    readonly limits: DriveLimits;
    readonly sources: Record<DriveLimitKey, LimitSource>;
}

/**
 * A user's limits, from the levels that apply to them.
 *
 * `defaults` is the instance's own setting, itself falling back to the code
 * defaults key by key.
 */
export function resolveDriveLimits(
    defaults: DriveLimitLayer,
    levels: Partial<Record<DriveLimitScope, readonly DriveLimitLayer[]>>
): ResolvedLimits {
    const order: DriveLimitScope[] = ["user", "group", "role", "org"];
    const merged = order.map((scope) => [scope, mergeLevel(levels[scope] ?? [])] as const);
    const limits = {} as Record<DriveLimitKey, LimitValue>;
    const sources = {} as Record<DriveLimitKey, LimitSource>;
    for (const key of DRIVE_LIMIT_KEYS) {
        const found = merged.find(([, layer]) => layer[key] !== undefined);
        if (found) {
            limits[key] = found[1][key] as LimitValue;
            sources[key] = found[0];
        } else {
            limits[key] =
                defaults[key] !== undefined
                    ? (defaults[key] as LimitValue)
                    : DEFAULT_DRIVE_LIMITS[key];
            sources[key] = "default";
        }
    }
    return { limits, sources };
}

export type UploadRefusal = "fileTooLarge" | "storageFull";

/**
 * The most bytes one write may carry, and why that is the cap.
 *
 * `writtenBefore` is what an earlier part of the same file already put there
 * (a resumed or chunked upload continues at an offset), and `replacing` is what
 * the file being overwritten counted for, since that comes back once replaced.
 * Null means no cap. Zero or less means nothing more fits.
 */
export function uploadAllowance(
    limits: Pick<DriveLimits, "storageBytes" | "maxFileBytes">,
    usage: number,
    options: { readonly writtenBefore?: number; readonly replacing?: number } = {}
): { readonly maxBytes: number | null; readonly reason: UploadRefusal | null } {
    const before = Math.max(0, options.writtenBefore ?? 0);
    const replacing = Math.max(0, options.replacing ?? 0);
    const byFile = limits.maxFileBytes === null ? null : limits.maxFileBytes - before;
    const byStorage = limits.storageBytes === null ? null : limits.storageBytes - usage + replacing;
    if (byFile === null && byStorage === null) return { maxBytes: null, reason: null };
    if (byStorage === null || (byFile !== null && byFile <= byStorage))
        return { maxBytes: byFile, reason: "fileTooLarge" };
    return { maxBytes: byStorage, reason: "storageFull" };
}

/** Whether a declared size is already known not to fit. */
export function refusesUpfront(
    allowance: { maxBytes: number | null },
    declared: number | null
): boolean {
    if (allowance.maxBytes === null) return false;
    if (allowance.maxBytes <= 0) return true;
    return declared !== null && declared > allowance.maxBytes;
}

/** Which Drive limit an upload's 413 answer names. */
export function uploadRefusalOf(body: string | null | undefined): UploadRefusal {
    try {
        return (JSON.parse(body ?? "") as { error?: unknown }).error === "storageFull"
            ? "storageFull"
            : "fileTooLarge";
    } catch {
        return "fileTooLarge";
    }
}
