/**
 * Runs each wanted plugin in a process of its own and keeps it running.
 *
 * The process is an Electron utility process in the app (VS Code runs its
 * extensions the same way, out of the main process), so a plugin that crashes
 * or hangs never takes the app down. One that exits on its own is started again
 * after 1 s, 2 s, 4 s... up to a minute; a run of a minute counts as healthy and
 * forgets the crashes, and five crashes in a row stop it as failed until it is
 * wanted again (re-enabled, updated, or its device plugged in again).
 *
 * Every message from it is checked (`plugin-protocol.ts`) and every call answered
 * only when granted. The process itself is given by `fork`, so this is tested
 * without Electron.
 */

import { pluginMessageSchema, judgeCall, type PluginMethod, type AppMessage, type PluginLive } from "@/shared/plugin-protocol";
import type { PluginManifest, PluginPermission, PluginSettingValue, UsbDevice } from "@polaris/core/device-plugins";

export interface PluginChild {
    postMessage(message: AppMessage): void;
    kill(): void;
    onMessage(listener: (message: unknown) => void): void;
    onExit(listener: (code: number) => void): void;
}

export interface WantedPlugin {
    readonly manifest: PluginManifest;
    readonly granted: readonly PluginPermission[];
    readonly entryPath: string;
    readonly settings: Record<string, PluginSettingValue>;
}

export type RunState = "starting" | "running" | "restarting" | "failed";

export interface PluginRun {
    readonly state: RunState;
    readonly crashes: number;
    /** What the plugin last said about its device. */
    readonly status: { readonly state: "connected" | "sleeping" | "busy" | "error"; readonly detail?: string; readonly code?: string; } | null;
}

export interface SupervisorOptions {
    readonly fork: (wanted: WantedPlugin) => PluginChild;
    readonly call: (id: string, method: PluginMethod, params: unknown) => Promise<unknown>;
    readonly onChange?: () => void;
    /** A running plugin's live values (`state` messages), passed on as they come. */
    readonly onLive?: (id: string, live: PluginLive) => void;
    /** A running plugin's channel levels, while a page watches it ([`watch`]). */
    readonly onLevels?: (id: string, levels: readonly (number | null)[]) => void;
    /** A running plugin's device screen as it shows it (a PNG data URL, or null with the screen off), while a page watches it. */
    readonly onFrame?: (id: string, png: string | null) => void;
    readonly log?: (id: string, level: "info" | "warn" | "error", text: string) => void;
    readonly now?: () => number;
    readonly setTimer?: (run: () => void, ms: number) => unknown;
    readonly clearTimer?: (timer: unknown) => void;
    /** The app's language (`es-ES`), sent on every start so a plugin's own texts follow it. */
    readonly locale?: () => string;
}

export const HEALTHY_MS = 60_000;
export const MAX_CRASHES = 5;

export function restartDelay(crashes: number): number {
    return Math.min(1_000 * 2 ** Math.max(0, crashes - 1), 60_000);
}

interface Slot {
    wanted: WantedPlugin;
    child: PluginChild | null;
    state: RunState;
    crashes: number;
    startedAt: number;
    timer: unknown;
    status: PluginRun["status"];
    /** Bumped on every start, so an old process's late messages and exit are ignored. */
    generation: number;
}

export function createSupervisor(options: SupervisorOptions) {
    const now = options.now ?? Date.now;
    const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    const slots = new Map<string, Slot>();
    let devices: readonly UsbDevice[] = [];
    /** The plugins a page watches now: they meter their channels, the rest read nothing. */
    const watched = new Set<string>();
    /** Whether this computer is locked, told to every plugin as it changes and to each one as it starts. */
    let locked = false;

    const changed = () => options.onChange?.();

    function start(slot: Slot): void {
        const generation = ++slot.generation;
        const { manifest } = slot.wanted;
        slot.state = "starting";
        slot.startedAt = now();
        let child: PluginChild;
        try {
            child = options.fork(slot.wanted);
        } catch {
            crashed(slot, generation);
            return;
        }
        slot.child = child;
        child.onMessage((raw) => {
            if (slot.generation !== generation) return;
            const parsed = pluginMessageSchema.safeParse(raw);
            if (!parsed.success) {
                options.log?.(manifest.id, "warn", "ignored a message of the wrong shape");
                return;
            }
            const message = parsed.data;
            if (message.type === "ready") {
                slot.state = "running";
                changed();
            } else if (message.type === "log") options.log?.(manifest.id, message.level, message.text);
            else if (message.type === "state") options.onLive?.(manifest.id, { knobs: message.knobs, ...(message.notes ? { notes: message.notes } : {}), ...(message.page ? { page: message.page } : {}), ...(message.programs ? { programs: message.programs } : {}) });
            else if (message.type === "levels") options.onLevels?.(manifest.id, message.levels);
            else if (message.type === "frame") options.onFrame?.(manifest.id, message.png);
            else if (message.type === "status") {
                slot.status = { state: message.state, ...(message.detail === undefined ? {} : { detail: message.detail }), ...(message.code === undefined ? {} : { code: message.code }) };
                changed();
            } else {
                const verdict = judgeCall(slot.wanted.granted, message.method, message.params);
                if (!verdict.ok) {
                    child.postMessage({ type: "reply", id: message.id, ok: false, error: verdict.error });
                    return;
                }
                options.call(manifest.id, verdict.method, verdict.params).then(
                    (value) => slot.generation === generation && child.postMessage({ type: "reply", id: message.id, ok: true, value }),
                    () => slot.generation === generation && child.postMessage({ type: "reply", id: message.id, ok: false, error: "failed" })
                );
            }
        });
        child.onExit(() => crashed(slot, generation));
        child.postMessage({ type: "start", id: manifest.id, version: manifest.version, permissions: slot.wanted.granted, devices, settings: slot.wanted.settings, live: true, locked, ...(options.locale ? { locale: options.locale() } : {}) });
        if (watched.has(manifest.id)) child.postMessage({ type: "watch", on: true, frames: true });
        changed();
    }

    function crashed(slot: Slot, generation: number): void {
        if (slot.generation !== generation || slots.get(slot.wanted.manifest.id) !== slot) return;
        slot.child = null;
        slot.crashes = now() - slot.startedAt >= HEALTHY_MS ? 1 : slot.crashes + 1;
        if (slot.crashes >= MAX_CRASHES) {
            slot.state = "failed";
            options.log?.(slot.wanted.manifest.id, "error", `stopped after ${slot.crashes} crashes in a row`);
        } else {
            slot.state = "restarting";
            slot.timer = setTimer(() => {
                slot.timer = null;
                if (slots.get(slot.wanted.manifest.id) === slot) start(slot);
            }, restartDelay(slot.crashes));
        }
        changed();
    }

    function stopSlot(slot: Slot): void {
        slot.generation++;
        if (slot.timer) clearTimer(slot.timer);
        slot.timer = null;
        if (slot.child) {
            try {
                slot.child.postMessage({ type: "stop" });
            } catch {
                // Already gone.
            }
            slot.child.kill();
        }
        slot.child = null;
    }

    return {
        /** Run it (a failed one starts afresh); one already running at this version is left as it is. */
        want(wanted: WantedPlugin): void {
            const id = wanted.manifest.id;
            const slot = slots.get(id);
            if (slot && slot.state !== "failed" && slot.wanted.manifest.version === wanted.manifest.version && slot.wanted.entryPath === wanted.entryPath) return;
            if (slot) stopSlot(slot);
            const fresh: Slot = { wanted, child: null, state: "starting", crashes: 0, startedAt: 0, timer: null, status: null, generation: 0 };
            slots.set(id, fresh);
            start(fresh);
        },
        /** Stop it and forget it: no restart. */
        drop(id: string): void {
            const slot = slots.get(id);
            if (!slot) return;
            stopSlot(slot);
            slots.delete(id);
            changed();
        },
        devices(next: readonly UsbDevice[]): void {
            devices = next;
            for (const slot of slots.values()) slot.child?.postMessage({ type: "devices", devices });
        },
        settings(id: string, settings: Record<string, PluginSettingValue>): void {
            const slot = slots.get(id);
            if (!slot) return;
            slot.wanted = { ...slot.wanted, settings };
            slot.child?.postMessage({ type: "settings", settings });
        },
        /** The computer was locked or unlocked: a device can hide what its screen shows. */
        locked(on: boolean): void {
            if (on === locked) return;
            locked = on;
            for (const slot of slots.values()) slot.child?.postMessage({ type: "locked", on });
        },
        /** Whether the computer is locked, as last told. */
        isLocked(): boolean {
            return locked;
        },
        /** A page started or stopped watching this plugin's live values. */
        watch(id: string, on: boolean): void {
            if (on === watched.has(id)) return;
            if (on) watched.add(id);
            else watched.delete(id);
            slots.get(id)?.child?.postMessage({ type: "watch", on, frames: true });
        },
        running(): string[] {
            return [...slots.keys()];
        },
        snapshot(): Record<string, PluginRun> {
            const out: Record<string, PluginRun> = {};
            for (const [id, slot] of slots) out[id] = { state: slot.state, crashes: slot.crashes, status: slot.status };
            return out;
        },
        stopAll(): void {
            for (const id of [...slots.keys()]) this.drop(id);
        }
    };
}

export type Supervisor = ReturnType<typeof createSupervisor>;
