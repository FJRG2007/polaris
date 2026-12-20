import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { pluginMessageSchema } from "@/shared/plugin-protocol";
import { resolveViewFile } from "@/main/plugins/view";
import { readPluginManifest } from "@polaris/core/device-plugins";

/** The first device plugin, as CI packages it (clients/device-plugins/hercules-stream100). */
const folder = new URL("../../../../device-plugins/hercules-stream100/", import.meta.url);
const entry = createRequire(import.meta.url)(fileURLToPath(new URL("any/main.cjs", folder))) as {
    run(options: unknown): void;
    describe(error: string, ownership: unknown): { state: string; detail?: string; code?: string; };
    connectedStatus(access: string): { state: string; detail?: string; code?: string; };
    gamesOf(value: unknown): string[] | null;
    actionNamesOf(value: unknown): string | null;
    holdsOwnAction(values: Record<string, unknown>): boolean;
};

type Read = { report?: Uint8Array; error?: string; };

/** A native module whose reader answers the scripted reads, then waits forever. Nothing touches a real device or volume. */
function fakeNative(reads: Read[], actions: string[][] = [], playing: () => Promise<string> = async () => "null") {
    const feed = vi.fn(() => actions.shift() ?? []);
    const setLocale = vi.fn();
    const setCall = vi.fn();
    const setNowPlaying = vi.fn();
    const setGames = vi.fn();
    const setActionNames = vi.fn();
    const setLocked = vi.fn();
    const nowPlaying = vi.fn(playing);
    const setSettings = vi.fn();
    const reset = vi.fn();
    const close = vi.fn();
    const native = {
        Reader: class {
            next() {
                const read = reads.shift();
                return read ? Promise.resolve(read) : new Promise<Read>(() => {});
            }
            close = close;
        },
        Controller: class {
            constructor(readonly settings: string) {}
            feed = feed;
            setSettings = setSettings;
            reset = reset;
            setLocale = setLocale;
            setCall = setCall;
            setNowPlaying = setNowPlaying;
            setGames = setGames;
            setActionNames = setActionNames;
            setLocked = setLocked;
        },
        nowPlaying,
        settingsFromPlugin: (values: string) => `full:${values}`,
        ownershipJson: () => JSON.stringify({ observed: {}, ownership: { state: "herculesSdk" } })
    };
    return { native, feed, setSettings, reset, close, setLocale, setCall, setNowPlaying, setGames, setActionNames, setLocked, nowPlaying };
}

function fakePort() {
    let listener: (event: { data: unknown; }) => void = () => {};
    const sent: unknown[] = [];
    return {
        sent,
        port: { postMessage: (message: unknown) => sent.push(message), on: (_: string, next: typeof listener) => (listener = next) },
        deliver: (data: unknown) => listener({ data })
    };
}

const flush = () => new Promise((done) => setTimeout(done, 0));

describe("Hercules Stream 100 plugin", () => {
    it("ships a manifest the app reads, with one entry on every platform it is built for", () => {
        const manifest = readPluginManifest(JSON.parse(readFileSync(new URL("manifest.json", folder), "utf8")));
        expect(manifest?.id).toBe("hercules-stream100");
        expect(manifest?.claims).toEqual([{ vendorId: 0x06f8, productId: 0xe053, name: "Hercules Stream 100" }]);
        expect(manifest?.entries).toEqual(Object.fromEntries(["win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"].map((platform) => [platform, "main.cjs"])));
        expect(manifest?.settings.map((setting) => setting.key)).toContain("button4");
    });

    it("says who holds the controller when it cannot be read", () => {
        expect(entry.describe("notFound", { ownership: { state: "absent" } }).state).toBe("sleeping");
        expect(entry.describe("notFound", { ownership: { state: "herculesBusy" } }).detail).toMatch(/Close Hercules Stream Control/);
        expect(entry.describe("notFound", { ownership: { state: "unknown", service: "Foo" } }).detail).toMatch(/Foo/);
        expect(entry.describe("busy", null).state).toBe("busy");
        expect(entry.describe("unsupported", null).state).toBe("error");
        expect(entry.describe("noAccess", null).state).toBe("error");
    });

    it("names every sentence it can, so the page says it in the reader's language", () => {
        const cases: [string, unknown][] = [["busy", null], ["noAccess", null], ["unsupported", null], ["io", null], ["notFound", { ownership: { state: "absent" } }], ["notFound", { ownership: { state: "herculesBusy" } }], ["notFound", { ownership: { state: "herculesSdk" } }], ["notFound", { ownership: { state: "other" } }]];
        const codes = cases.map(([error, held]) => entry.describe(error, held).code);
        expect(codes).toEqual(["otherProgram", "noAccess", "unsupported", "stopped", "unplugged", "herculesApp", "herculesDriver", "noControls"]);
        for (const [error, held] of cases) expect(pluginMessageSchema.safeParse({ type: "status", ...entry.describe(error, held) }).success).toBe(true);
        // The service's own name is only in the English words, so that one stays uncoded.
        expect(entry.describe("notFound", { ownership: { state: "unknown", service: "Foo" } }).code).toBeUndefined();
        // Its own sentences ship in its manifest, in every language; the page has only the shared ones.
        const manifest = readPluginManifest(JSON.parse(readFileSync(new URL("manifest.json", folder), "utf8")));
        expect(Object.keys(manifest?.statusTexts ?? {}).sort()).toEqual(["herculesApp", "herculesDriver", "perAppNeedsMacos", "perAppNotAllowed"]);
        for (const [error, held] of cases) {
            const said = entry.describe(error, held);
            const text = said.code ? manifest?.statusTexts?.[said.code] : undefined;
            if (!text) continue;
            expect(Object.keys(text).sort()).toEqual(["en-US", "es-ES"]);
            expect(text["en-US"]).toBe(said.detail);
        }
        for (const access of ["needsNewerMacos", "notAllowed"]) {
            const said = entry.connectedStatus(access);
            expect(manifest?.statusTexts?.[said.code ?? ""]?.["en-US"]).toBe(said.detail);
        }
    });

    it("reports in, call actions out to the app, under the names the app knows", async () => {
        const report = new Uint8Array(11);
        const fake = fakeNative([{ error: "notFound" }, { report }], [["call.hangup", "call.mic"]]);
        const { port, sent, deliver } = fakePort();
        const exit = vi.fn();
        entry.run({ port, native: fake.native, now: () => 1_000, sleep: () => Promise.resolve(), exit });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: { knob1: "music" } });
        await flush();

        for (const message of sent) expect(pluginMessageSchema.safeParse(message).success).toBe(true);
        expect(sent[0]).toEqual({ type: "ready" });
        expect(sent).toContainEqual({ type: "status", state: "busy", code: "herculesDriver", detail: "The Stream 100 still has the Hercules driver. It works here once Polaris' driver is on it." });
        expect(sent).toContainEqual({ type: "status", state: "connected" });
        expect(fake.feed).toHaveBeenCalledWith(report, 1_000);
        const calls = sent.filter((message) => (message as { type: string; }).type === "call") as { id: number; params: unknown; }[];
        expect(calls.map((message) => message.params)).toEqual([{ action: "call.leave" }, { action: "call.mic" }]);

        for (const message of calls) deliver({ type: "reply", id: message.id, ok: true, value: null });
        deliver({ type: "settings", settings: { knob1: "games" } });
        expect(fake.setSettings).toHaveBeenCalledWith(`full:${JSON.stringify({ knob1: "games" })}`);

        deliver({ type: "stop" });
        expect(fake.close).toHaveBeenCalled();
        expect(exit).toHaveBeenCalledWith(0);
    });

    it("draws the screen in the app's language, or this system's on an app that sends none", async () => {
        const spanish = fakeNative([]);
        const first = fakePort();
        entry.run({ port: first.port, native: spanish.native, every: () => null, exit: vi.fn() });
        first.deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: {}, locale: "es-ES" });
        expect(spanish.setLocale).toHaveBeenCalledWith("es-ES");

        const older = fakeNative([]);
        const second = fakePort();
        entry.run({ port: second.port, native: older.native, every: () => null, exit: vi.fn() });
        second.deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: {} });
        expect(older.setLocale).toHaveBeenCalledWith(Intl.DateTimeFormat().resolvedOptions().locale);
    });

    it("follows the app's call on the call page, and treats a refused or older app as no call", async () => {
        const fake = fakeNative([]);
        const { port, sent, deliver } = fakePort();
        const ticks: (() => void)[] = [];
        entry.run({ port, native: fake.native, every: (tick: () => void) => ticks.push(tick), exit: vi.fn() });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: ["polaris-actions"], devices: [], settings: { display: "call" } });
        const asked = () => sent.filter((message) => (message as { method?: string; }).method === "polaris.state") as { id: number; }[];
        expect(asked()).toHaveLength(1);
        for (const message of sent) expect(pluginMessageSchema.safeParse(message).success).toBe(true);
        const call = { participants: [{ id: "u1", name: "Ana", speaking: true, muted: false, deafened: false }], selfMuted: true, selfDeafened: false };
        deliver({ type: "reply", id: asked()[0]!.id, ok: true, value: { call } });
        await flush();
        expect(fake.setCall).toHaveBeenLastCalledWith(JSON.stringify(call));

        ticks[0]!();
        deliver({ type: "reply", id: asked()[1]!.id, ok: false, error: "unknown-method" });
        await flush();
        expect(fake.setCall).toHaveBeenLastCalledWith("null");
        // Never reads what is playing on the call page.
        expect(fake.nowPlaying).not.toHaveBeenCalled();
    });

    it("hands the app's running games to a knob on games, and leaves an app that sends none alone", async () => {
        const fake = fakeNative([]);
        const { port, sent, deliver } = fakePort();
        const ticks: (() => void)[] = [];
        let clock = 0;
        entry.run({ port, native: fake.native, now: () => clock, every: (tick: () => void) => ticks.push(tick), exit: vi.fn() });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: ["polaris-actions"], devices: [], settings: { knob3: "games" } });
        const asked = () => sent.filter((message) => (message as { method?: string; }).method === "polaris.state") as { id: number; }[];
        expect(asked()).toHaveLength(1);
        deliver({ type: "reply", id: asked()[0]!.id, ok: true, value: { call: null, games: ["eldenring.exe", 42, "", "cs2.exe"] } });
        await flush();
        expect(fake.setGames).toHaveBeenLastCalledWith(["eldenring.exe", "cs2.exe"]);

        // Not asked again before the app's detection could have looked again.
        ticks[0]!();
        await flush();
        expect(asked()).toHaveLength(1);
        clock = 15_000;
        ticks[0]!();
        // An app older than `games`: the native module keeps what it knows.
        deliver({ type: "reply", id: asked()[1]!.id, ok: true, value: { call: null } });
        await flush();
        expect(fake.setGames).toHaveBeenCalledTimes(1);

        // No knob on games: never asked.
        deliver({ type: "settings", settings: { knob3: "music" } });
        clock = 60_000;
        ticks[0]!();
        await flush();
        expect(asked()).toHaveLength(2);
        expect(entry.gamesOf({ games: "eldenring.exe" })).toBeNull();
    });

    it("names a button's custom action on the screen from the app's answer, and asks only while a button holds one", async () => {
        const fake = fakeNative([]);
        const { port, sent, deliver } = fakePort();
        const ticks: (() => void)[] = [];
        let clock = 0;
        entry.run({ port, native: fake.native, now: () => clock, every: (tick: () => void) => ticks.push(tick), exit: vi.fn() });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: ["polaris-actions"], devices: [], settings: { button2: "custom:obs" } });
        const asked = () => sent.filter((message) => (message as { method?: string; }).method === "polaris.state") as { id: number; }[];
        expect(asked()).toHaveLength(1);
        deliver({ type: "reply", id: asked()[0]!.id, ok: true, value: { call: null, actions: { "custom:obs": "Start stream", "launcher:x": 7 } } });
        await flush();
        expect(fake.setActionNames).toHaveBeenLastCalledWith(JSON.stringify({ "custom:obs": "Start stream" }));
        // A call page is not drawn for a names-only read.
        expect(fake.setCall).not.toHaveBeenCalled();

        // Not asked again within ten seconds; a renamed action shows after them.
        ticks[0]!();
        await flush();
        expect(asked()).toHaveLength(1);
        clock = 10_000;
        ticks[0]!();
        expect(asked()).toHaveLength(2);
        // An app older than `actions` leaves the names alone.
        deliver({ type: "reply", id: asked()[1]!.id, ok: true, value: { call: null } });
        await flush();
        expect(fake.setActionNames).toHaveBeenCalledTimes(1);

        // A button newly given one asks at once; only call actions: never asked.
        deliver({ type: "settings", settings: { button1: "launcher:system:lock" } });
        expect(asked()).toHaveLength(3);
        deliver({ type: "settings", settings: { button1: "call.mic" } });
        clock = 60_000;
        ticks[0]!();
        await flush();
        expect(asked()).toHaveLength(3);
        expect(entry.actionNamesOf({ actions: ["x"] })).toBeNull();
    });

    it("shows what the system says is playing on the now-playing page, and nothing when it cannot say", async () => {
        const answers = [async () => JSON.stringify({ title: "Canción", artist: "Rosalía", playing: true }), async () => { throw new Error("no bus"); }];
        const fake = fakeNative([], [], () => answers.shift()!());
        const { port, sent, deliver } = fakePort();
        const ticks: (() => void)[] = [];
        entry.run({ port, native: fake.native, every: (tick: () => void) => ticks.push(tick), exit: vi.fn() });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: { display: "nowPlaying" } });
        await flush();
        expect(fake.setNowPlaying).toHaveBeenLastCalledWith(JSON.stringify({ title: "Canción", artist: "Rosalía", playing: true }));
        ticks[0]!();
        await flush();
        expect(fake.setNowPlaying).toHaveBeenLastCalledWith("null");
        expect(sent).toContainEqual({ type: "log", level: "warn", text: "could not read what is playing: no bus" });
        // The mixer page reads neither.
        deliver({ type: "settings", settings: { display: "mixer" } });
        ticks[0]!();
        await flush();
        expect(fake.nowPlaying).toHaveBeenCalledTimes(2);
        expect(sent.some((message) => (message as { method?: string; }).method === "polaris.state")).toBe(false);
    });

    it("runs a list's device steps on the controller, the app's through the app, and refuses one that lasts while held", async () => {
        const fake = fakeNative([{ report: new Uint8Array(11) }], [["custom:stack.button1"]]);
        const runAction = vi.fn(() => true);
        Object.assign(fake.native.Controller.prototype, { runAction });
        const { port, sent, deliver } = fakePort();
        entry.run({ port, native: fake.native, now: () => 5, sleep: () => Promise.resolve(), exit: vi.fn() });
        const button1 = [{ action: "device:media.playPause" }, { action: "call.mic" }, { action: "device:discord.ptt" }, { action: "device:hold2" }, { action: "device:page.next" }];
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: { button1 } });
        for (let i = 0; i < 3; i++) await flush();
        const asked = () => sent.filter((message) => (message as { method?: string; }).method === "polaris.action") as { id: number; params: unknown; }[];
        expect(asked().map((message) => message.params)).toEqual([{ action: "call.mic" }]);
        deliver({ type: "reply", id: asked()[0]!.id, ok: true, value: null });
        for (let i = 0; i < 3; i++) await flush();
        expect(runAction.mock.calls).toEqual([["device:media.playPause"], ["device:page.next"]]);
        expect(sent.filter((message) => (message as { method?: string; }).method === "discord.command")).toEqual([]);
        const warned = sent.filter((message) => (message as { type: string; level?: string; }).type === "log").map((message) => (message as { text: string; }).text);
        expect(warned).toContain("Button 1: step 3 (device:discord.ptt) did not run");
        expect(warned).toContain("Button 1: step 4 (device:hold2) did not run");
    });

    it("finds the controller once its new driver comes up: not found while it re-enumerates, then connected", async () => {
        const fake = fakeNative([{ error: "notFound" }, { error: "notFound" }, { report: new Uint8Array(11) }]);
        fake.native.ownershipJson = () => JSON.stringify({ observed: {}, ownership: { state: "direct" } });
        const { port, deliver, sent } = fakePort();
        const sleep = vi.fn(() => Promise.resolve());
        entry.run({ port, native: fake.native, now: () => 5, sleep, exit: vi.fn() });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: {} });
        for (let i = 0; i < 5; i++) await flush();
        const statuses = sent.filter((message) => (message as { type: string }).type === "status").map((message) => (message as { state: string; code?: string }).code ?? (message as { state: string }).state);
        expect(statuses).toEqual(["noControls", "connected"]);
        // It kept trying between the reads, and fed the report that came.
        expect(sleep).toHaveBeenCalledTimes(2);
        expect(fake.feed).toHaveBeenCalledTimes(1);
    });

    it("feeds the device's level meter while it is plugged in, and the page's only while it is watched", async () => {
        const fake = fakeNative([{ report: new Uint8Array(11) }]);
        const meterJson = vi.fn(() => "[42,null,7,80]");
        const levelsJson = vi.fn(() => "[42,null,7,80]");
        Object.assign(fake.native.Controller.prototype, { meterJson, levelsJson });
        const timers: { tick: () => void; ms: number; stopped: boolean; }[] = [];
        const every = (tick: () => void, ms: number) => {
            const timer = { tick, ms, stopped: false };
            timers.push(timer);
            return timer;
        };
        const stopEvery = (timer: { stopped: boolean; }) => {
            timer.stopped = true;
        };
        const { port, sent, deliver } = fakePort();
        entry.run({ port, native: fake.native, now: () => 7_000, sleep: () => Promise.resolve(), exit: vi.fn(), every, stopEvery });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: {} });
        await flush();
        const meter = () => timers.filter((timer) => timer.ms === 40 && !timer.stopped);
        // The default look draws a meter: read for the device, nothing sent to a page nobody watches.
        expect(meter()).toHaveLength(1);
        meter()[0]!.tick();
        expect(meterJson).toHaveBeenCalledWith(7_000);
        expect(sent.some((message) => (message as { type: string; }).type === "levels")).toBe(false);

        deliver({ type: "watch", on: true });
        meter()[0]!.tick();
        expect(sent).toContainEqual({ type: "levels", levels: [42, null, 7, 80] });
        expect(meter()).toHaveLength(1);

        // Meter off and the page closed: nothing is read at all.
        deliver({ type: "watch", on: false });
        deliver({ type: "settings", settings: { meterStyle: "off" } });
        expect(meter()).toHaveLength(0);
        deliver({ type: "stop" });
    });

    it("forgets the knobs' baseline when the controller goes away", async () => {
        const fake = fakeNative([{ report: new Uint8Array(11) }, { error: "io" }]);
        const { port, deliver } = fakePort();
        entry.run({ port, native: fake.native, now: () => 5, sleep: () => Promise.resolve(), exit: vi.fn() });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: {} });
        await flush();
        expect(fake.reset).toHaveBeenCalledTimes(1);
    });

    describe("its screen preview", () => {
        const manifest = readPluginManifest(JSON.parse(readFileSync(new URL("manifest.json", folder), "utf8")))!;
        const root = fileURLToPath(new URL("any/", folder));
        const view = createRequire(import.meta.url)(fileURLToPath(new URL("any/view/view.js", folder))) as {
            wordsFor(locale: string): { categories: Record<string, string>; displays: Record<string, string>; labelSizes: Record<string, string>; fits: Record<string, string>; caption: string; driver: Record<string, unknown> & { failed: Record<string, string> } };
            readDriver(value: unknown): { state: string; hercules: boolean; installed: boolean; failure: string | null } | null;
            driverSentence(driver: unknown): string | null;
            DRIVER_FAILURES: readonly string[];
            readValues(values: unknown): Record<string, unknown>;
            fill(text: string, values: Record<string, unknown>): string;
            tokenEntries(tokens: unknown): Array<[string, string]>;
            DEFAULTS: Record<string, unknown>;
        };

        it("is declared, and everything its page loads is served from its folder, with no inline script", () => {
            expect(manifest.view).toBe("view/index.html");
            const html = readFileSync(new URL("any/view/index.html", folder), "utf8");
            const loaded = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]!);
            expect(loaded.sort()).toEqual(["programs.js", "view.css", "view.js"]);
            for (const path of loaded) expect(resolveViewFile(root, manifest.view!, path)).not.toBeNull();
            const scripts = html.match(/<script[^>]*>/g) ?? [];
            expect(scripts.length).toBeGreaterThan(0);
            for (const tag of scripts) expect(tag).toMatch(/^<script src="[^"]+">$/);
        });

        it("names exactly the choices the manifest declares, and starts from its defaults", () => {
            const PICKED_FROM_THUMBNAILS = new Set(["actionZoneStyle", "meterStyle"]);
            const words = view.wordsFor("en-US");
            for (const setting of manifest.settings) {
                // The look styles are picked from the device's own thumbnails on the page,
                // labeled by the manifest; the preview script draws none of them.
                if (setting.kind === "choice" && !PICKED_FROM_THUMBNAILS.has(setting.key)) {
                    // Only the choices the preview draws: what a knob follows, the page, the name size and the fits.
                    const labels = setting.key === "display" ? words.displays : setting.key === "labelSize" ? words.labelSizes : setting.key.endsWith("Fit") ? words.fits : /^knob\d$/.test(setting.key) ? words.categories : null;
                    if (labels) expect(Object.keys(labels).sort(), setting.key).toEqual(setting.options.map((option) => option.value).sort());
                }
                if (setting.key in view.DEFAULTS) expect(view.DEFAULTS[setting.key], setting.key).toBe(setting.default);
            }
            expect(Object.keys(view.wordsFor("es-ES").categories).sort()).toEqual(Object.keys(words.categories).sort());
            expect(Object.keys(view.wordsFor("es-ES")).sort()).toEqual(Object.keys(words).sort());
            expect(view.wordsFor("fr-FR")).toBe(words);
        });

        it("says where the driver stands only where the app says it is needed, in both languages", () => {
            expect(view.readDriver(null)).toBeNull();
            expect(view.readDriver({ state: "other" })).toBeNull();
            // Missing with no failure: the app is setting it up by itself, Hercules driver or not.
            expect(view.driverSentence(view.readDriver({ state: "needed", hercules: true }))).toBe("settingUp");
            expect(view.driverSentence(view.readDriver({ state: "needed", hercules: false }))).toBe("settingUp");
            expect(view.driverSentence(view.readDriver({ state: "repair" }))).toBe("repair");
            // Declined or failed: what does not work, beside the reason and the page's action.
            expect(view.driverSentence(view.readDriver({ state: "needed", hercules: true, failure: "declined" }))).toBe("stopped");
            expect(view.driverSentence(view.readDriver({ state: "repair", failure: "binding" }))).toBe("stopped");
            expect(view.driverSentence(view.readDriver({ state: "installed" }))).toBe("installed");
            // On the device, but Windows starts it only after a restart; an old failure no longer applies once it is on.
            expect(view.driverSentence(view.readDriver({ state: "installed", pending: true }))).toBe("pending");
            expect(view.readDriver({ state: "installed", failure: "restart" })?.failure).toBeNull();
            expect(view.readDriver({ state: "needed", failure: "restart" })?.failure).toBe("restart");
            expect(view.driverSentence(view.readDriver({ state: "notNeeded" }))).toBeNull();
            expect(view.driverSentence(view.readDriver({ state: "unplugged", installed: true }))).toBeNull();
            expect(view.driverSentence(view.readDriver({ state: "unplugged", installed: false }))).toBe("unplugged");
            expect(view.readDriver({ state: "needed" })?.failure).toBeNull();
            expect(view.readDriver({ state: "needed", failure: "declined" })?.failure).toBe("declined");
            expect(view.readDriver({ state: "needed", failure: "C:\secret" })?.failure).toBe("failed");
            const en = view.wordsFor("en-US").driver;
            const es = view.wordsFor("es-ES").driver;
            expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
            expect(Object.keys(en.failed).sort()).toEqual([...view.DRIVER_FAILURES].sort());
            expect(Object.keys(es.failed).sort()).toEqual([...view.DRIVER_FAILURES].sort());
        });

        it("never asks for a manual install, and names the page's action as the manifest labels it", () => {
            const label = manifest.requires["win32-x64"]!.find((item) => item.key === "driver")!.label;
            const texts = (driver: Record<string, unknown> & { failed: Record<string, string> }) => [...Object.values(driver).filter((value): value is string => typeof value === "string"), ...Object.values(driver.failed)];
            const statuses = Object.values(manifest.statusTexts ?? {});
            const missing = manifest.requires["win32-x64"]!.map((item) => item.missing!);
            for (const [locale, driver] of [["en-US", view.wordsFor("en-US").driver], ["es-ES", view.wordsFor("es-ES").driver]] as const) {
                const all = [...texts(driver), ...statuses.map((text) => text[locale]!), ...missing.map((text) => text[locale]!)];
                for (const text of all) expect(text, text).not.toMatch(/from this page|desde esta página|reinstall|reinstala|install it|instálalo/i);
                for (const text of Object.values(driver.failed)) expect(text, text).toContain(label[locale]!);
            }
        });

        it("reads what is stored field by field", () => {
            expect(view.readValues({ knob1: "music", knob2: "loud", button1: null, button4: "call.leave", brightness: 400 })).toMatchObject({
                knob1: "music",
                knob2: "music",
                button1: "none",
                button4: "call.hangup",
                brightness: 100
            });
            expect(view.fill(view.wordsFor("en-US").caption, { display: "Off", brightness: 40 })).toBe("Off, 40% brightness. Sample volumes: on the device each bar follows its knob.");
            expect(view.tokenEntries({ "--primary": "1 2% 3%", "color": "red", "--x": 4 })).toEqual([["--primary", "1 2% 3%"]]);
        });
        it("lays its settings out as the controller: knobs as dials, buttons as buttons", () => {
            const looks = Object.fromEntries(manifest.groups.map((group) => [group.key, group.look]));
            // The look's pictures and fits name a knob too, but they are the screen's, drawn as rows.
            for (const setting of manifest.settings.filter((item) => item.group !== "look")) {
                if (setting.key.startsWith("knob")) expect(looks[setting.group!], setting.key).toBe("dials");
                if (setting.key.startsWith("button")) expect(looks[setting.group!], setting.key).toBe("buttons");
            }
        });
    });
});

describe("the header while per-app volume cannot be used", () => {
    it("says why on macOS, and nothing when it can", () => {
        expect(entry.connectedStatus("ready")).toEqual({ state: "connected" });
        expect(entry.connectedStatus("needsNewerMacos")).toMatchObject({ state: "connected", code: "perAppNeedsMacos" });
        expect(entry.connectedStatus("notAllowed")).toMatchObject({ state: "connected", code: "perAppNotAllowed" });
        expect(entry.connectedStatus("notAsked")).toMatchObject({ state: "connected", code: "perAppNotAllowed" });
        for (const access of ["needsNewerMacos", "notAllowed"]) expect(pluginMessageSchema.safeParse({ type: "status", ...entry.connectedStatus(access) }).success).toBe(true);
    });
});

describe("the lock screen", () => {
    it("follows the computer's lock from the start and on every change", () => {
        const fake = fakeNative([]);
        const { port, deliver } = fakePort();
        entry.run({ port, native: fake.native, every: () => null, exit: vi.fn() });
        deliver({ type: "start", id: "hercules-stream100", version: "0.1.0", permissions: [], devices: [], settings: {}, locked: true });
        expect(fake.setLocked).toHaveBeenLastCalledWith(true);
        deliver({ type: "locked", on: false });
        expect(fake.setLocked).toHaveBeenLastCalledWith(false);
        deliver({ type: "locked", on: true });
        expect(fake.setLocked).toHaveBeenLastCalledWith(true);
    });
});

describe("which controls make the plugin ask for action names", () => {
    it("counts a custom action on a later page and on a knob press", () => {
        expect(entry.holdsOwnAction({ button1: "call.mic" })).toBe(false);
        expect(entry.holdsOwnAction({ button2: "custom:obs" })).toBe(true);
        expect(entry.holdsOwnAction({ "button3@2": "launcher:system:lock" })).toBe(true);
        expect(entry.holdsOwnAction({ "press4@3": "custom:obs" })).toBe(true);
        expect(entry.holdsOwnAction({ programs: "custom:not-a-button" })).toBe(false);
    });
});
