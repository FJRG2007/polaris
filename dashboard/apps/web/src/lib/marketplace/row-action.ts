/**
 * What a marketplace row offers, on one line: install it here (one click, the
 * best file for the picked place), or open it once installed; use it online
 * through a provider the person holds a key for, or add a key for the
 * cheapest provider serving it. When neither applies the row says why instead
 * of offering a button that fails.
 *
 * Pure and client-safe.
 */

import type { OnlineChoice } from "@/lib/marketplace/online-choice";
import type { Verdict } from "@/lib/polar/local-models/estimate";
import type { TargetDownload, TargetKind } from "@/lib/polar/local-models/targets";

/** How long a started download may take to show up on the machine before it counts as failed. */
export const INSTALL_WAITING_MS = 90_000;
const ACTIVE = new Set(["queued", "downloading", "verifying"]);

export type LocalAction =
    | { kind: "installed" }
    | { kind: "installing"; percent: number | null }
    | { kind: "install"; target: { kind: "server" | "computer"; id: string }; quant: string };

export type OnlineAction =
    | { kind: "use"; entryId: string; providerName: string }
    | { kind: "add-key"; provider: string; providerName: string };

/** Why the row has no local action (or no action at all). */
export type RowReason =
    | "not-local"
    | "no-place"
    | "place-busy"
    | "checking"
    | "unsized"
    | "no-file"
    | "unloadable"
    | "gated"
    | "too-big"
    | "no-provider";

export interface RowActions {
    local: LocalAction | null;
    online: OnlineAction | null;
    /** Why there is no local action; null when there is one. */
    reason: RowReason | null;
}

export interface RowInput {
    /** The Hub repository with the weights; null when it cannot run locally. */
    localRepo: string | null;
    kind: string;
    /** This person has somewhere to install to. */
    canDownload: boolean;
    installed: boolean;
    /** A download started from this row, while it runs. */
    installing: { percent: number | null } | null;
    /** The picked place, with why it cannot take a download now. */
    target: { kind: "server" | "computer"; id: string; reason: string | null } | null;
    /** Facts asked and not answered yet. */
    pending: boolean;
    /** The estimate on the picked place; null when nothing sizes the model there. */
    fit: {
        quant: string;
        build: boolean;
        verdict: Verdict;
        unloadable?: true;
        gated?: true;
    } | null;
    online?: OnlineChoice;
}

function localAction(input: RowInput): LocalAction | RowReason {
    if (!input.localRepo || input.kind !== "text") return "not-local";
    if (input.installed) return { kind: "installed" };
    if (input.installing) return { kind: "installing", percent: input.installing.percent };
    if (!input.canDownload || !input.target) return "no-place";
    if (input.target.reason) return "place-busy";
    if (!input.fit) return input.pending ? "checking" : "unsized";
    if (input.fit.gated) return "gated";
    if (input.fit.unloadable) return "unloadable";
    if (input.fit.build) return "no-file";
    if (input.fit.verdict === "no") return "too-big";
    return {
        kind: "install",
        target: { kind: input.target.kind, id: input.target.id },
        quant: input.fit.quant
    };
}

/** The row's actions. Pure. */
export function rowActions(input: RowInput): RowActions {
    const local = localAction(input);
    const online: OnlineAction | null = input.online?.use
        ? {
              kind: "use",
              entryId: input.online.use.entryId,
              providerName: input.online.use.providerName
          }
        : input.online?.addKey
          ? {
                kind: "add-key",
                provider: input.online.addKey.provider,
                providerName: input.online.addKey.providerName
            }
          : null;
    if (typeof local !== "string") return { local, online, reason: null };
    // A model that never runs here and is served nowhere: say the second.
    const reason = local === "not-local" && !online ? "no-provider" : local;
    return { local: null, online, reason };
}

/** A one-click install started from a row. */
export interface InstallState {
    phase: "starting" | "running" | "done" | "failed";
    percent: number | null;
    chatHref: string | null;
    target: { kind: TargetKind; id: string };
    quant: string;
    startedAt: number;
}

/** The step a row's install is at, from what the machine reports. Pure. */
export function installStep(
    held: InstallState,
    targets: readonly { kind: TargetKind; id: string; downloads: readonly TargetDownload[] }[],
    now: number
): InstallState {
    const on = targets.find(
        (entry) => entry.kind === held.target.kind && entry.id === held.target.id
    );
    const download =
        on?.downloads.find((entry) => entry.quant === held.quant) ?? on?.downloads[0] ?? null;
    if (!download)
        return now - held.startedAt > INSTALL_WAITING_MS ? { ...held, phase: "failed" } : held;
    if (download.phase === "done")
        return { ...held, phase: "done", percent: 100, chatHref: download.chatHref ?? null };
    if (!ACTIVE.has(download.phase) && download.phase !== "paused")
        return { ...held, phase: "failed" };
    const percent =
        download.sizeBytes > 0
            ? Math.min(99, Math.floor((download.receivedBytes / download.sizeBytes) * 100))
            : null;
    return { ...held, phase: "running", percent };
}
