/**
 * The rules of end-to-end encrypted Drive (docs/drive-e2ee-proposal.md), apart
 * from the database and the environment so every shape is tested before it
 * ships. The owner's decisions they encode:
 *
 * - The whole personal Drive is encrypted, behind a release constant and a
 *   per-account switch, both off by default (`driveE2eeStateFrom`).
 * - A saved recovery kit is required before migration starts (decision 3,
 *   `migrationRefusal`).
 * - Plain originals stay in a holding area 14 days after their sealed copy is
 *   verified, and only then are purged (decision 4, `purgeAfterFrom`,
 *   `mayPurge`); until then "Turn encryption off" brings every file back.
 * - Server-run agents (Polar, MCP tools) read an encrypted item only through a
 *   grant approved from another of the owner's own devices, per item and for a
 *   limited time (decision 6, `grantRefusal`).
 * - Google integrations are off inside an encrypted Drive (decision 6,
 *   `integrationAllowed`): Google reads what it is given.
 */

/** Release default. A release turns it on; nobody sets a variable (repo CLAUDE.md). */
export const DRIVE_E2EE_DEFAULT_ON = false;

/** Days a plain original is held after its sealed copy is verified (decision 4). */
export const PURGE_HOLD_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a server-run agent's grant may last once approved. */
export const GRANT_DEFAULT_SECONDS = 15 * 60;
export const GRANT_MAX_SECONDS = 24 * 60 * 60;
export const GRANT_MIN_SECONDS = 60;
/** How long a request waits for the owner's approval before it lapses. */
export const GRANT_REQUEST_SECONDS = 10 * 60;
/** Requests one account can have waiting at once; more are refused, not queued. */
export const GRANT_PENDING_MAX = 20;

export type DriveE2eeServed = "on" | "held" | "off";

/**
 * Whether the feature is served on this instance. `POLARIS_INTERNAL_DRIVE_E2EE`
 * is an internal flag, not a setting: `1` on, `0` held (the kill switch: nothing
 * new is sealed, and everything already sealed keeps opening, since a sealed
 * file has no plain copy to fall back to after its purge). Otherwise the
 * release default. Any other value is the default, so a typo never flips it.
 * Off with something already sealed is held instead, so a file that exists
 * only sealed never stops opening. It does not depend on sealed chat: the
 * account keys it needs are served whenever it is.
 */
export function driveE2eeStateFrom(value: string | undefined, defaultOn: boolean, sealedAlready: boolean): DriveE2eeServed {
    const set = value?.trim();
    if (set === "1") return "on";
    if (set === "0") return "held";
    if (defaultOn) return "on";
    return sealedAlready ? "held" : "off";
}

/** An account's own state: `off` until the person turns it on. */
export type AccountState = "off" | "migrating" | "on" | "reverting";
export const ACCOUNT_STATES: ReadonlyArray<AccountState> = ["off", "migrating", "on", "reverting"];

export function accountStateFrom(stored: string | null | undefined): AccountState {
    return ACCOUNT_STATES.includes(stored as AccountState) ? (stored as AccountState) : "off";
}

/**
 * The state as the account sees it. `migrating` and `reverting` mean work on
 * migration items; with none in the ledger (nothing migrates the plain Drive
 * yet) there is no work, so a switch left in either reads as where it was
 * going rather than as progress that never moves.
 */
export function effectiveAccountState(state: AccountState, items: Readonly<Record<ItemState, number>>): AccountState {
    const open = items.plain + items.sealed + items.verified;
    if (state === "migrating" && open === 0) return "on";
    if (state === "reverting" && open === 0) return "off";
    return state;
}

export type MigrationRefusal = "unavailable" | "held" | "no-drive-key" | "no-recovery-kit" | "already-on";

/** Why turning encryption on is refused, or null when it may start. The kit comes first: no kit, no migration. */
export function migrationRefusal(input: {
    served: DriveE2eeServed;
    hasDriveKey: boolean;
    hasRecoveryKit: boolean;
    state: AccountState;
}): MigrationRefusal | null {
    if (input.served === "off") return "unavailable";
    if (input.served === "held") return "held";
    if (input.state === "migrating" || input.state === "on") return "already-on";
    if (!input.hasRecoveryKit) return "no-recovery-kit";
    if (!input.hasDriveKey) return "no-drive-key";
    return null;
}

export type RevertRefusal = "not-on" | "purged" | "has-files";

/**
 * Whether "Turn encryption off" can still bring every file back: only while
 * nothing has been purged, and while the encrypted tree is empty. A file put
 * there exists only sealed, and with encryption off nothing can open it or
 * delete it, so it has to be saved or deleted first.
 */
export function revertRefusal(input: { state: AccountState; purged: number; nodes: number }): RevertRefusal | null {
    if (input.state !== "migrating" && input.state !== "on") return "not-on";
    if (input.purged > 0) return "purged";
    if (input.nodes > 0) return "has-files";
    return null;
}

export type ItemState = "plain" | "sealed" | "verified" | "purged";

const NEXT: Record<ItemState, ReadonlyArray<ItemState>> = {
    plain: ["sealed"],
    // A sealed copy that does not reopen goes back to plain and is sealed again.
    sealed: ["verified", "plain"],
    // Turning encryption off before the purge brings the plain original back.
    verified: ["purged", "plain"],
    purged: []
};

/** Whether a migration item may move from `from` to `to`. Repeating a state is a no-op, which keeps the sweep idempotent. */
export function itemTransitionAllowed(from: ItemState, to: ItemState): boolean {
    return from === to || NEXT[from].includes(to);
}

/** When a verified item's plain original may be purged. */
export function purgeAfterFrom(verifiedAt: Date, holdDays: number = PURGE_HOLD_DAYS): Date {
    return new Date(verifiedAt.getTime() + holdDays * DAY_MS);
}

/** The one destructive step: verified, past its holding window, and the account not turning encryption off. */
export function mayPurge(item: { state: string; purgeAfter: Date | null }, account: AccountState, now: Date): boolean {
    return item.state === "verified" && item.purgeAfter !== null && item.purgeAfter.getTime() <= now.getTime() && (account === "on" || account === "migrating");
}

export type GrantRefusal = "not-owner" | "same-device" | "not-pending" | "expired" | "bad-duration";

/**
 * Whether a grant request may be approved. Only the owner, only from another of
 * their devices than the one the request came from (a compromised tab cannot
 * approve itself), only while it is pending and has not lapsed.
 */
export function grantRefusal(
    grant: { userId: string; status: string; requestedFrom: string; expiresAt: Date; ttlSeconds: number },
    approver: { userId: string; deviceId: string },
    now: Date
): GrantRefusal | null {
    if (grant.userId !== approver.userId) return "not-owner";
    if (grant.status !== "pending") return "not-pending";
    if (grant.expiresAt.getTime() <= now.getTime()) return "expired";
    if (grant.requestedFrom === approver.deviceId) return "same-device";
    if (!Number.isInteger(grant.ttlSeconds) || grant.ttlSeconds < GRANT_MIN_SECONDS || grant.ttlSeconds > GRANT_MAX_SECONDS) return "bad-duration";
    return null;
}

/** Whether an approved grant still lets the agent read. */
export function grantActive(grant: { status: string; expiresAt: Date; sealedKey: Uint8Array | null }, now: Date): boolean {
    return grant.status === "approved" && grant.sealedKey !== null && grant.expiresAt.getTime() > now.getTime();
}

/**
 * Integrations that hand a file's clear bytes to Google; all are off inside an
 * encrypted Drive. `gdrive` is the Google Drive storage driver
 * (`@polaris/storage` drivers/gdrive.ts), `office-google` the Office import and
 * save-back through a linked Google account (`lib/office/google.ts`).
 */
export type ClearIntegration = "gdrive" | "office-google";
const CLEAR_INTEGRATIONS: ReadonlySet<string> = new Set<ClearIntegration>(["gdrive", "office-google"]);

export function integrationAllowed(integration: string, account: AccountState): boolean {
    if (account === "off") return true;
    return !CLEAR_INTEGRATIONS.has(integration);
}
