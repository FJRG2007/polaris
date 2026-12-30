/**
 * What the app's own screens ask of the main process: the Manage window (hosts,
 * app settings, updates) and the recovery screen. Checked against a schema here
 * before anything acts; pure, so it is tested without a runtime. `ipc.ts` only
 * accepts them from the window of that kind.
 */

import { z } from "zod";
import type { ServerRow } from "@/shared/servers";
import type { UpdateCheck } from "@/shared/update-check";
import { PREFERENCE_TOGGLES, type PreferenceToggle } from "@/shared/bridge";

/** How a listed host is doing: `broken` when its page last failed here. */
export type HostHealth = "online" | "offline" | "unknown" | "broken";

export type ManageSection = "hosts" | "plugins" | "app";

export interface ManageState {
    readonly servers: readonly (ServerRow & { readonly isDefault: boolean; })[];
    readonly version: string;
    /** The version installed and waiting for a restart. */
    readonly updateReady: string | null;
    readonly preferences: {
        readonly openAtLogin: boolean;
        readonly hardwareAcceleration: boolean;
        readonly restartPending: boolean;
    } & Readonly<Partial<Record<PreferenceToggle, boolean>>>;
    /** The section to open on. */
    readonly section: ManageSection;
}

export type ManageOutcome = { readonly ok: true; readonly message?: string; } | { readonly ok: false; readonly error: string; };

export interface ManageHost {
    state(): ManageState;
    health(origin: string): Promise<HostHealth>;
    add(address: string, name: string): Promise<ManageOutcome>;
    edit(origin: string, address: string, name: string): Promise<ManageOutcome>;
    remove(origin: string): ManageOutcome;
    open(origin: string): Promise<ManageOutcome>;
    makeDefault(origin: string): ManageOutcome;
    browser(origin: string): void;
    toggle(name: PreferenceToggle, on: boolean): boolean;
    openAtLogin(on: boolean): Promise<boolean>;
    hardwareAcceleration(on: boolean): boolean;
    restart(): ManageOutcome;
    checkUpdates(): Promise<UpdateCheck>;
    installUpdate(): ManageOutcome;
    report(): Promise<void>;
    diagnostics(): Promise<void>;
    pluginLog(id: string): readonly string[];
}

const origin = z.string().min(1).max(2048);
const address = z.string().max(2048);
const name = z.string().max(200);
const on = z.boolean();

export const manageRequestSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("state") }),
    z.object({ kind: z.literal("health"), origin }),
    z.object({ kind: z.literal("add"), address, name }),
    z.object({ kind: z.literal("edit"), origin, address, name }),
    z.object({ kind: z.literal("remove"), origin }),
    z.object({ kind: z.literal("open"), origin }),
    z.object({ kind: z.literal("default"), origin }),
    z.object({ kind: z.literal("browser"), origin }),
    z.object({ kind: z.literal("toggle"), name: z.enum(PREFERENCE_TOGGLES), on }),
    z.object({ kind: z.literal("login"), on }),
    z.object({ kind: z.literal("gpu"), on }),
    z.object({ kind: z.literal("restart") }),
    z.object({ kind: z.literal("check-update") }),
    z.object({ kind: z.literal("install-update") }),
    z.object({ kind: z.literal("report") }),
    z.object({ kind: z.literal("diagnostics") }),
    z.object({ kind: z.literal("plugin-log"), id: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/) })
]);

export type ManageRequest = z.infer<typeof manageRequestSchema>;

/** Answer a request from the Manage window; null for anything that is not one,
 *  or that names a host not on the list. */
export async function handleManage(raw: unknown, host: ManageHost): Promise<unknown> {
    const parsed = manageRequestSchema.safeParse(raw);
    if (!parsed.success) return null;
    const request = parsed.data;
    const unlisted = (value: string) => !host.state().servers.some((server) => server.origin === value);
    if ((request.kind === "health" || request.kind === "browser" || request.kind === "default") && unlisted(request.origin)) return null;
    switch (request.kind) {
        case "state":
            return host.state();
        case "health":
            return host.health(request.origin);
        case "add":
            return host.add(request.address, request.name);
        case "edit":
            return host.edit(request.origin, request.address, request.name);
        case "remove":
            return host.remove(request.origin);
        case "open":
            return host.open(request.origin);
        case "default":
            return host.makeDefault(request.origin);
        case "browser":
            return host.browser(request.origin);
        case "toggle":
            return host.toggle(request.name, request.on);
        case "login":
            return host.openAtLogin(request.on);
        case "gpu":
            return host.hardwareAcceleration(request.on);
        case "restart":
            return host.restart();
        case "check-update":
            return host.checkUpdates();
        case "install-update":
            return host.installUpdate();
        case "report":
            return host.report();
        case "diagnostics":
            return host.diagnostics();
        case "plugin-log":
            return host.pluginLog(request.id);
    }
}

/** What the recovery screen draws, words included, so its page holds none. */
export interface RecoveryState {
    readonly title: string;
    readonly detail: string;
    /** The host's name or address, and what else is known about the failure. */
    readonly note: string;
    readonly canWait: boolean;
    readonly servers: readonly { readonly origin: string; readonly label: string; }[];
    readonly words: Readonly<Record<"reload" | "wait" | "browser" | "switchTo" | "manage" | "plugins" | "report" | "reportNote" | "failed", string>>;
}

export const recoveryActionSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.enum(["reload", "wait", "browser", "manage", "plugins", "report"]) }),
    z.object({ kind: z.literal("switch"), origin })
]);

export type RecoveryAction = z.infer<typeof recoveryActionSchema>;
