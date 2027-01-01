import { describe, expect, it } from "vitest";
import * as view from "@/shared/computer-screen";
import { standingOf } from "@/shared/computer-access";
import { eyeScript } from "@/main/computer-control/eye-source";
import type { AppChoice } from "@/shared/computer-access";
import type { ControlInput, PixelRect } from "@/shared/remote-control";
import { ComputerEngine, type EngineDeps } from "@/main/computer-control/engine";
import type { ComputerOp } from "../../../../dashboard/packages/core/src/computer-control";

const SHEETS = "C:\\Apps\\Sheets.exe";
const NOTES = "C:\\Apps\\Notes.exe";
const SAFE = "C:\\Apps\\1Password.exe";

const win = (handle: number, path: string, bounds: PixelRect, more: Partial<view.EyeWindow> = {}): view.EyeWindow =>
    ({ handle, path, title: "Untitled", bounds, front: false, through: false, unseen: false, ...more });

const at = (x: number, y: number, width: number, height: number): PixelRect => ({ x, y, width, height });

interface World {
    windows: view.EyeWindow[];
    elements: view.EyeElement[];
    state: view.EyeState;
    enabled: boolean;
    pages: string[];
    onType: () => void;
    answer: AppChoice | null;
    now: number;
}

function setup(patch: Partial<World> = {}) {
    const world: World = {
        // A second screen to the left of the main one, so coordinates go negative.
        windows: [win(1, SHEETS, at(-2560, 0, 2560, 1440), { front: true })],
        elements: [
            { type: "button", name: "Save", value: "", bounds: at(-2560, 0, 100, 40), password: false, enabled: true },
            { type: "edit", name: "Secret", value: "hunter2", bounds: at(-2000, 100, 200, 30), password: true, enabled: true }
        ],
        state: { locked: false, idleMs: 60_000, password: false, screen: at(-2560, 0, 4480, 1440) },
        enabled: true,
        pages: ["https://example.test/page"],
        onType: () => undefined,
        answer: "once",
        now: 100_000,
        ...patch
    };
    const log = { input: [] as ControlInput[], moves: [] as [number, number][], typed: "", released: 0, asked: [] as string[], captured: [] as { parts: readonly PixelRect[]; masks: readonly PixelRect[]; }[], kept: new Map<string, "always" | "deny">() };
    const deps: EngineDeps = {
        platform: "win32",
        own: ["C:\\Polaris\\polaris.exe"],
        enabled: () => world.enabled,
        selfAddresses: () => ["https://polaris.test", "http://192.0.2.10:3000"],
        eye: () => ({
            windows: async () => world.windows,
            tree: async () => world.elements,
            capture: async (_area, _max, parts, masks) => {
                log.captured.push({ parts, masks });
                return { data: "AAAA", width: 1280, height: 720 };
            },
            state: async () => world.state,
            focus: async () => undefined,
            page: async () => world.pages
        }),
        hands: () => ({
            move: (x, y) => void log.moves.push([x, y]),
            apply: (events) => void log.input.push(...events),
            type: (text) => {
                log.typed += text;
                world.onType();
            },
            release: () => void (log.released += 1),
            close: () => undefined
        }),
        kept: () => log.kept,
        keep: (key, answer) => void log.kept.set(key, answer),
        grants: () => [...log.kept].map(([key, answer]) => ({ key, name: key, answer })),
        forget: (key) => void log.kept.delete(key),
        ask: async (name) => {
            log.asked.push(name);
            return world.answer;
        },
        startApps: async () => [{ name: "Vault helper", path: SAFE, shortcut: "x.lnk" }, { name: "Notes", path: NOTES, shortcut: "n.lnk" }],
        launch: async () => undefined,
        draw: () => undefined,
        indicator: () => undefined,
        now: () => world.now,
        sleep: async (ms) => void (world.now += ms)
    };
    const engine = new ComputerEngine(deps);
    const look: ComputerOp = { kind: "look", image: true };
    const act = (step: Extract<ComputerOp, { kind: "act"; }>["step"]) => engine.run("t1", { kind: "act", step, image: false });
    return { world, log, engine, look, act };
}

describe("what Polar may do on this computer", () => {
    it("does nothing until the person turned it on here", async () => {
        const { engine, look, log } = setup({ enabled: false });
        expect(await engine.run("t1", look)).toEqual({ ok: false, code: "off" });
        expect(log.captured).toEqual([]);
    });

    it("asks before an app, and blacks out every app that was not allowed", async () => {
        const { engine, world, log, look } = setup();
        world.windows = [
            win(2, SAFE, at(-2560, 0, 500, 500)),
            win(1, SHEETS, at(-2560, 0, 2560, 1440), { front: true }),
            win(3, NOTES, at(0, 0, 800, 600))
        ];
        const answer = await engine.run("t1", { ...look, screen: true } as ComputerOp);
        expect(answer.ok).toBe(true);
        expect(log.asked).toEqual(["Sheets"]);
        const { parts, masks } = log.captured[0]!;
        const covers = (x: number, y: number) => parts.some((p) => x >= p.x && y >= p.y && x < p.x + p.width && y < p.y + p.height);
        expect(covers(-100, 700)).toBe(true);
        // Under the password manager, and the app nobody allowed.
        expect(covers(-2400, 100)).toBe(false);
        expect(covers(100, 100)).toBe(false);
        expect(masks).toEqual([at(-2000, 100, 200, 30)]);
    });

    it("never gives the value of a password field", async () => {
        const { engine, look } = setup();
        const answer = await engine.run("t1", look);
        expect(answer.ok && answer.text).toContain("password field");
        expect(JSON.stringify(answer)).not.toContain("hunter2");
    });

    it("refuses a protected app whatever its window is called, and its second window", async () => {
        const { engine, world, log, act, look } = setup();
        await engine.run("t1", look);
        world.windows = [win(9, SAFE, at(-2560, 0, 400, 400), { title: "Sheets - budget", front: true }), ...world.windows];
        expect(await act({ action: "click", x: 20, y: 10 })).toEqual({ ok: false, code: "protected", app: "1password" });
        expect(await act({ action: "type", text: "hello" })).toMatchObject({ ok: false, code: "protected" });
        expect(log.input).toEqual([]);
        expect(log.typed).toBe("");
        expect(await engine.run("t1", { kind: "open_app", app: "Vault helper", image: false })).toMatchObject({ ok: false, code: "protected" });
    });

    it("keeps a no, and does not ask again", async () => {
        const { engine, log, look } = setup({ answer: "deny" });
        expect(await engine.run("t1", look)).toMatchObject({ ok: false, code: "denied" });
        expect(await engine.run("t1", look)).toMatchObject({ ok: false, code: "denied" });
        expect(log.asked).toHaveLength(1);
    });

    it("keeps nothing when the prompt is left unanswered", async () => {
        const { engine, log, look } = setup({ answer: null });
        expect(await engine.run("t1", look)).toMatchObject({ ok: false, code: "denied" });
        expect(log.kept.size).toBe(0);
    });

    it("maps a point of a scaled screenshot onto a screen left of the main one", async () => {
        const { engine, log, look, act } = setup();
        await engine.run("t1", look);
        // 2560 wide shown at 1280: half scale.
        await act({ action: "click", x: 100, y: 200 });
        expect(log.moves.at(-1)).toEqual([-2360, 400]);
        expect(await act({ action: "click", x: 5000, y: 10 })).toEqual({ ok: false, code: "stale" });
        await act({ action: "click", element: "e1" });
        expect(log.moves.at(-1)).toEqual([-2510, 20]);
    });

    it("never types into a password field", async () => {
        const { engine, world, log, look, act } = setup();
        await engine.run("t1", look);
        expect(await act({ action: "type", element: "e2", text: "x" })).toEqual({ ok: false, code: "password" });
        world.state = { ...world.state, password: true };
        expect(await act({ action: "type", text: "x" })).toEqual({ ok: false, code: "password" });
        expect(log.typed).toBe("");
    });

    it("refuses the system key and types a chord in order", async () => {
        const { engine, log, look, act } = setup();
        await engine.run("t1", look);
        expect(await act({ action: "keys", keys: "win+r" })).toEqual({ ok: false, code: "unsupported" });
        await act({ action: "keys", keys: "ctrl+s" });
        expect(log.input.map((e) => (e.t === "key" ? `${e.code}:${e.down}` : ""))).toEqual(["ControlLeft:true", "KeyS:true", "KeyS:false", "ControlLeft:false"]);
    });

    it("lets go of the keys on Stop and stays stopped until the turn ends", async () => {
        const { engine, log, look, act } = setup();
        await engine.run("t1", look);
        await act({ action: "click", element: "e1" });
        engine.stop();
        expect(log.released).toBe(1);
        expect(await act({ action: "click", element: "e1" })).toEqual({ ok: false, code: "stopped" });
        await engine.run("t1", { kind: "end" });
        expect((await engine.run("t1", look)).ok).toBe(true);
    });

    it("serves one task at a time, and frees the computer when it ends or goes quiet", async () => {
        const { engine, world, look } = setup();
        await engine.run("t1", look);
        expect(await engine.run("t2", look)).toEqual({ ok: false, code: "busy" });
        world.now += 4 * 60_000;
        expect((await engine.run("t2", look)).ok).toBe(true);
    });

    it("waits while the person is using the computer, then asks to look again", async () => {
        const { engine, world, log, look, act } = setup();
        await engine.run("t1", look);
        await act({ action: "click", element: "e1" });
        world.now += 5_000;
        world.state = { ...world.state, idleMs: 100 };
        expect(await act({ action: "click", element: "e1" })).toEqual({ ok: false, code: "paused" });
        expect(log.moves).toHaveLength(1);
    });

    it("stops on a locked screen", async () => {
        const { engine, world, look } = setup();
        world.state = { ...world.state, locked: true };
        expect(await engine.run("t1", look)).toEqual({ ok: false, code: "locked" });
    });
});

describe("a browser and the system's shell", () => {
    const CHROME = "C:\\Apps\\chrome.exe";
    const browser = () => [win(3, CHROME, at(-2560, 0, 2560, 1440), { front: true })];

    it("never uses or shows a browser on this Polaris, at any of its addresses", async () => {
        for (const page of ["https://polaris.test/polar", "http://192.0.2.10:3000/"]) {
            const { engine, log, look } = setup({ windows: browser(), pages: [page] });
            expect(await engine.run("t1", look)).toMatchObject({ ok: false, code: "protected" });
            expect(log.asked).toEqual([]);
        }
    });

    it("presses nothing that allows where the page cannot be read", async () => {
        const { engine, world, log, look, act } = setup({ windows: browser(), pages: [] });
        world.elements = [{ type: "button", name: "Permitir", value: "", bounds: at(-2560, 0, 100, 40), password: false, enabled: true }];
        const seen = await engine.run("t1", look);
        expect(seen.ok && seen.scene?.unknownSite).toBe(true);
        expect(await act({ action: "click", x: 10, y: 10 })).toMatchObject({ ok: false, code: "protected" });
        expect(log.input).toEqual([]);
    });

    it("refuses the shell's dialogs and asks for the shell every time", () => {
        const explorer = { id: "C:\\Windows\\explorer.exe", name: "Explorer" };
        expect(standingOf({ ...explorer, className: "#32770" }, "win32")).toBe("never");
        expect(standingOf({ ...explorer, className: "CabinetWClass" }, "win32")).toBe("each-time");
        expect(standingOf({ id: "C:\\Windows\\System32\\mshta.exe", name: "x" }, "win32")).toBe("each-time");
    });
});

describe("the person steering a task", () => {
    it("does not do a step asked before a new instruction, then goes on with it", async () => {
        const { engine, log, look, act } = setup();
        await engine.run("t1", look);
        const old = act({ action: "click", element: "e1" });
        await engine.run("t1", { kind: "redirect" });
        expect(await old).toMatchObject({ ok: false, code: "redirected" });
        expect(log.moves).toEqual([]);
        expect((await act({ action: "click", element: "e1" })).ok).toBe(true);
    });

    it("presses nothing while paused, and goes on once resumed", async () => {
        const { engine, world, log, look, act } = setup();
        await engine.run("t1", look);
        await engine.run("t1", { kind: "hold", held: true });
        // The wait for the person runs on the fake clock.
        const held = act({ action: "click", element: "e1" });
        world.now += 60_000;
        expect(await held).toEqual({ ok: false, code: "paused" });
        await engine.run("t1", { kind: "hold", held: false });
        expect((await act({ action: "click", element: "e1" })).ok).toBe(true);
        expect(log.moves).toHaveLength(1);
    });

    it("frees a stopped task for the next instruction", async () => {
        const { engine, look } = setup();
        await engine.run("t1", look);
        await engine.run("t1", { kind: "stop" });
        expect(await engine.run("t1", look)).toEqual({ ok: false, code: "stopped" });
        await engine.run("t1", { kind: "redirect" });
        expect((await engine.run("t1", look)).ok).toBe(true);
    });

    it("hears nothing about another task", async () => {
        const { engine, look } = setup();
        await engine.run("t1", look);
        expect(await engine.run("t2", { kind: "stop" })).toMatchObject({ ok: false });
        expect((await engine.run("t1", look)).ok).toBe(true);
    });
});

describe("the apps list", () => {
    it("is read and trimmed from Polaris, and a removed app asks again", async () => {
        const { engine, log, look } = setup({ answer: "always" });
        await engine.run("t1", look);
        const listed = await engine.run("u", { kind: "grants" });
        expect(listed.ok && listed.grants).toHaveLength(1);
        await engine.run("u", { kind: "revoke", key: "c:\\apps\\sheets.exe" });
        expect(log.kept.size).toBe(0);
        await engine.run("t1", look);
        expect(log.asked).toHaveLength(2);
    });
});

describe("what a live conversation is shown", () => {
    it("asks nothing and shows only an app already allowed", async () => {
        const { engine, log } = setup();
        expect(await engine.glance(true)).toMatchObject({ image: null, text: null, blocked: "not-allowed", app: "Sheets" });
        log.kept.set("c:\\apps\\sheets.exe", "always");
        const seen = await engine.glance(true);
        expect(seen).toMatchObject({ image: "AAAA", blocked: null });
        expect(seen.text).toContain("password field");
        expect(seen.text).not.toContain("hunter2");
        expect(log.asked).toEqual([]);
        expect(engine.active).toBe(false);
    });

    it("sends a window the person asks to, but never a protected one", async () => {
        const { engine, log } = setup();
        expect(await engine.glance(true, true)).toMatchObject({ image: "AAAA", blocked: null });
        expect(log.asked).toEqual([]);
        const guarded = setup({ windows: [win(9, SAFE, at(0, 0, 400, 400), { front: true })] });
        expect(await guarded.engine.glance(true, true)).toMatchObject({ image: null, text: null });
    });

    it("drops the picture while a protected app is in front", async () => {
        const { engine, log } = setup({ windows: [win(9, SAFE, at(0, 0, 400, 400), { front: true })] });
        expect(await engine.glance(true)).toMatchObject({ image: null, blocked: "protected" });
        expect(log.captured).toEqual([]);
    });
});

describe("a look that has gone old", () => {
    it("does not click where an element used to be", async () => {
        const { engine, world, log, look, act } = setup();
        await engine.run("t1", look);
        world.windows = [win(1, SHEETS, at(-2000, 0, 2000, 1440), { front: true })];
        expect(await act({ action: "click", element: "e1" })).toEqual({ ok: false, code: "stale" });
        expect(await act({ action: "click", x: 10, y: 10 })).toEqual({ ok: false, code: "stale" });
        expect(log.moves).toEqual([]);
    });

    it("stops typing when the keyboard goes elsewhere, and says how far it got", async () => {
        const { engine, world, log, look, act } = setup();
        await engine.run("t1", look);
        world.onType = () => (world.windows = [win(5, NOTES, at(0, 0, 100, 100), { front: true })]);
        expect(await act({ action: "type", text: "a".repeat(50) })).toEqual({ ok: false, code: "stale", typed: 20 });
        expect(log.typed).toHaveLength(20);
    });

    it("stops typing on Stop between pieces", async () => {
        const { engine, world, log, look, act } = setup();
        await engine.run("t1", look);
        world.onType = () => engine.stop();
        expect(await act({ action: "type", text: "line one\nline two" })).toEqual({ ok: false, code: "stopped", typed: 9 });
        expect(log.typed).toBe("line one\n");
    });
});

describe("the screen's pure parts", () => {
    it("keeps the looking helper within Windows' command line", () => {
        expect(Buffer.from(eyeScript(), "utf16le").toString("base64").length).toBeLessThan(32_000);
    });

    it("stops on Esc twice within a second only", () => {
        const first = view.escTwice([], 0);
        expect(first.stop).toBe(false);
        expect(view.escTwice(first.presses, 900).stop).toBe(true);
        expect(view.escTwice(first.presses, 1_500).stop).toBe(false);
    });

    it("escapes what is drawn and asked", () => {
        expect(view.marksHtml([{ kind: "text", at: { x: 1, y: 20 }, text: "<script>" }])).not.toContain("<script>");
        expect(view.panelHtml("<b>", "x", [], [{ action: "once", label: "\"" }])).not.toContain("<b>");
    });
});
