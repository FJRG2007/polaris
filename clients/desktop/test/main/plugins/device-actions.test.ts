import { describe, expect, it } from "vitest";
import { deviceActionSchema } from "@polaris/core/device-plugins";
import { actionFingerprint, describeStep, DeviceActions, heldActionNames, POLARIS_STEP_UNAVAILABLE, readActionStore, runSteps, windowsKeyCodes, type ActionStore, type StepRunner } from "@/main/plugins/device-actions";

function fakes() {
    const log: string[] = [];
    let clock = 0;
    const runner: StepRunner = {
        open: async (path) => (log.push(`${clock} open ${path}`), true),
        website: async (url) => (log.push(`${clock} web ${url}`), true),
        run: async (file, args) => (log.push(`${clock} run ${file} ${JSON.stringify(args)}`), !file.endsWith("bad.exe")),
        hotkey: async (step) => (log.push(`${clock} key ${step.key}`), true),
        command: async (step) => (log.push(`${clock} command ${step.shell} ${step.line}`), true),
        text: async (text) => (log.push(`${clock} type ${text}`), true),
        discord: async (step) => (log.push(`${clock} discord ${step.op} ${step.to}`), true),
        polaris: async (action) => (log.push(`${clock} call ${action}`), true),
        launcher: async (entry) => (log.push(`${clock} launch ${entry}`), true),
        polarisStep: async (step) => {
            log.push(`${clock} polaris ${step.kind === "automation" ? step.automation : step.action}`);
            return step.kind === "action" && step.action === "deploy.restart" ? "You cannot do this in Polaris." : true;
        }
    };
    const sleep = async (ms: number) => {
        clock += ms;
    };
    return { log, runner, sleep, now: () => clock };
}

const AUTOMATION = "5b0b8f8e-3c43-4d55-8a3e-2f4f6f0c9a11";

const action = { id: "rec", name: "Record", steps: [{ kind: "hotkey" as const, key: "f9", ctrl: false, alt: false, shift: false, meta: false }], off: [{ kind: "hotkey" as const, key: "f10", ctrl: false, alt: false, shift: false, meta: false }] };

describe("device actions", () => {
    it("mutes Polaris, Discord and another app with one press, and unmutes them with the next", async () => {
        const { log, runner, sleep } = fakes();
        const mute = deviceActionSchema.parse({
            id: "mute-all",
            name: "Mute everywhere",
            steps: [{ kind: "polaris", action: "call.mic" }, { kind: "discord", op: "mute", to: "on" }, { kind: "hotkey", key: "space", ctrl: true, shift: true }],
            off: [{ kind: "polaris", action: "call.mic" }, { kind: "discord", op: "mute", to: "off" }, { kind: "hotkey", key: "space", ctrl: true, shift: true }]
        });
        expect(await runSteps(mute.steps, runner, sleep)).toBe(true);
        expect(await runSteps(mute.off!, runner, sleep)).toBe(true);
        expect(log).toEqual(["0 call call.mic", "0 discord mute on", "0 key space", "0 call call.mic", "0 discord mute off", "0 key space"]);
        expect(describeStep({ kind: "discord", op: "deafen", to: "toggle" })).toBe("Discord: switch deafen");
        expect(describeStep({ kind: "discord", op: "mute", to: "on" })).toBe("Discord: turn on mute");
        expect(describeStep({ kind: "discord", op: "leave", to: "toggle" })).toBe("Leave the Discord voice channel");
    });

    it("runs a command and typed text as steps of a macro", async () => {
        const { log, runner, sleep } = fakes();
        const ok = await runSteps([{ kind: "command", line: "echo hi", shell: "system", window: false }, { kind: "text", text: "hello" }], runner, sleep);
        expect(ok).toBe(true);
        expect(log).toEqual(["0 command system echo hi", "0 type hello"]);
    });

    it("refuses a command step with nothing in it, and a typed text that is empty", () => {
        expect(deviceActionSchema.safeParse({ id: "a", name: "A", steps: [{ kind: "command", line: "   " }] }).success).toBe(false);
        expect(deviceActionSchema.safeParse({ id: "a", name: "A", steps: [{ kind: "text", text: "" }] }).success).toBe(false);
        expect(deviceActionSchema.parse({ id: "a", name: "A", steps: [{ kind: "command", line: "dir" }] }).steps[0]).toEqual({ kind: "command", line: "dir", shell: "system", window: false });
    });

    it("names only the app's own actions a plugin's controls hold, for its screen", () => {
        const values = { button1: "call.mic", button2: "custom:obs", button3: "launcher:system:lock", button4: "custom:gone", press1: "custom:obs", brightness: 80, knob1: "games" };
        const names = heldActionNames(values, [{ id: "obs", name: "Start stream" }, { id: "other", name: "Unused" }], (entry) => (entry === "system:lock" ? "Lock" : undefined));
        expect(names).toEqual({ "custom:obs": "Start stream", "launcher:system:lock": "Lock" });
    });

    it("names the app's own actions in every step of a control's list", () => {
        const values = { button1: [{ action: "call.mic" }, { action: "custom:obs", delay: 200 }], hold1: [{ action: "launcher:system:lock" }], knob1: "games", brightness: 80 };
        const names = heldActionNames(values, [{ id: "obs", name: "Start stream" }], (entry) => (entry === "system:lock" ? "Lock" : undefined));
        expect(names).toEqual({ "custom:obs": "Start stream", "launcher:system:lock": "Lock" });
    });

    it("runs a macro in order on a fake clock and goes on after a failed step", async () => {
        const { log, runner, sleep } = fakes();
        const ok = await runSteps(
            [
                { kind: "run", file: "C:\\bad.exe", args: ["--a b"] },
                { kind: "delay", ms: 200 },
                { kind: "website", url: "https://example.com" },
                { kind: "delay", ms: 50 },
                { kind: "launcher", entry: "system:lock" }
            ],
            runner,
            sleep
        );
        expect(ok).toBe(false);
        expect(log).toEqual(['0 run C:\\bad.exe ["--a b"]', "200 web https://example.com", "250 launch system:lock"]);
    });

    it("asks before the first run, remembers the answer, asks again after a change, and alternates two states", async () => {
        const { log, runner, sleep } = fakes();
        let asked = 0;
        let answer = false;
        let stored: ActionStore | null = null;
        const actions = new DeviceActions({ read: async () => null, write: async (store) => void (stored = store), confirm: async () => (asked++, answer), runner, sleep });
        expect(await actions.save(action)).toBe(true);
        expect(await actions.run("rec")).toBe("declined");
        expect(log).toEqual([]);
        answer = true;
        expect(await actions.run("rec")).toBe("ran");
        expect(await actions.run("rec")).toBe("ran");
        expect(asked).toBe(2);
        expect(log).toEqual(["0 key f9", "0 key f10"]);
        expect(stored!.confirmed.rec).toBe(actionFingerprint(action));
        await actions.save({ ...action, name: "Renamed" });
        expect(await actions.run("rec")).toBe("ran");
        expect(asked).toBe(2);
        await actions.save({ ...action, steps: [{ kind: "open", path: "C:\\x" }] });
        await actions.run("rec");
        expect(asked).toBe(3);
        expect(await actions.run("nope")).toBe("unknown");
        expect(await actions.save({ ...action, steps: [{ kind: "run", file: "relative.exe", args: [] }] })).toBe(false);
    });

    it("adds an imported profile's actions turned off: a press runs nothing until it is turned on, then asks first", async () => {
        const { log, runner, sleep } = fakes();
        let asked = 0;
        let stored: ActionStore | null = null;
        const actions = new DeviceActions({ read: async () => null, write: async (store) => void (stored = store), confirm: async () => (asked++, true), runner, sleep });
        const imported = { id: "imp1", name: "From a file", steps: [{ kind: "website", url: "https://example.com/" }] };
        expect(await actions.addImported([imported])).toBe(true);
        expect((await actions.list())[0]).toMatchObject({ id: "imp1", disabled: true, confirmed: false });
        expect(await actions.run("imp1")).toBe("disabled");
        expect(asked).toBe(0);
        expect(log).toEqual([]);
        expect(await actions.enable("imp1")).toBe(true);
        expect(stored!.disabled).toEqual({});
        expect(await actions.run("imp1")).toBe("ran");
        expect(asked).toBe(1);
        expect(log).toEqual(["0 web https://example.com/"]);
        expect(await actions.enable("gone")).toBe(false);
        // A clash or a step that does not fit adds none of them.
        expect(await actions.addImported([{ ...imported, id: "imp2" }, imported])).toBe(false);
        expect(await actions.addImported([{ ...imported, id: "imp3", steps: [{ kind: "run", file: "cmd.exe", args: [] }] }])).toBe(false);
        expect((await actions.all()).map((item) => item.id)).toEqual(["imp1"]);
        expect(await actions.room()).toBe(199);
        expect(readActionStore({ actions: [imported], disabled: { imp1: true, gone: true } }).disabled).toEqual({ imp1: true });
    });

    it("drops stored entries that no longer fit and the answers of actions that are gone", () => {
        const store = readActionStore({ actions: [action, { id: "x", name: "bad", steps: [{ kind: "run", file: "obs" }] }, action], confirmed: { rec: "a", gone: "b" }, on: { gone: true } });
        expect(store.actions.map((item) => item.id)).toEqual(["rec"]);
        expect(store.confirmed).toEqual({ rec: "a" });
        expect(store.on).toEqual({});
        expect(readActionStore("garbage")).toEqual({ actions: [], confirmed: {}, on: {}, disabled: {} });
    });

    it("maps hotkeys to Windows key codes and says each step plainly", () => {
        expect(windowsKeyCodes({ kind: "hotkey", key: "m", ctrl: true, alt: false, shift: true, meta: false })).toEqual([0x11, 0x10, 0x4d]);
        expect(windowsKeyCodes({ kind: "hotkey", key: "f12", ctrl: false, alt: true, shift: false, meta: false })).toEqual([0x12, 0x7b]);
        expect(windowsKeyCodes({ kind: "hotkey", key: "mediaPlayPause", ctrl: false, alt: false, shift: false, meta: false })).toEqual([0xb3]);
        expect(describeStep({ kind: "run", file: "C:\\obs.exe", args: ["--startrecording"] })).toBe('Run C:\\obs.exe with "--startrecording"');
        expect(describeStep({ kind: "hotkey", key: "m", ctrl: true, alt: false, shift: false, meta: false })).toBe("Press Ctrl+M");
        expect(describeStep({ kind: "command", line: "shutdown /a", shell: "system", window: false })).toBe("Run this shell command: shutdown /a");
        expect(describeStep({ kind: "command", line: "Get-Date", shell: "powershell", window: true })).toBe("Run this PowerShell command in a window: Get-Date");
        expect(describeStep({ kind: "text", text: "gg\nwp" })).toBe('Type "gg\\nwp"');
        expect(describeStep({ kind: "automation", automation: AUTOMATION, label: "Lights off" })).toBe('Run the Polaris automation "Lights off"');
        expect(describeStep({ kind: "action", action: "chat.send", options: { conversationId: "c1", text: "hi" }, label: "Send a chat message" })).toBe('In Polaris: Send a chat message (conversationId: "c1", text: "hi")');
        expect(describeStep({ kind: "action", action: "deploy.restart", options: {}, label: "" })).toBe("In Polaris: deploy.restart");
    });

    it("runs Polaris steps in their place, goes on after one that failed, and keeps what Polaris said", async () => {
        const { log, runner, sleep } = fakes();
        const said: string[] = [];
        const ok = await runSteps(
            [
                { kind: "automation", automation: AUTOMATION, label: "" },
                { kind: "action", action: "deploy.restart", options: {}, label: "" },
                { kind: "delay", ms: 100 },
                { kind: "action", action: "chat.send", options: { text: "hi" }, label: "" }
            ],
            runner,
            sleep,
            (message) => said.push(message)
        );
        expect(ok).toBe(false);
        expect(log).toEqual([`0 polaris ${AUTOMATION}`, "0 polaris deploy.restart", "100 polaris chat.send"]);
        expect(said).toEqual(["You cannot do this in Polaris."]);
        // An app with no way to reach Polaris fails the step and still runs the rest.
        const { polarisStep: _, ...offline } = runner;
        const missing: string[] = [];
        expect(await runSteps([{ kind: "automation", automation: AUTOMATION, label: "" }, { kind: "website", url: "https://example.com" }], offline, sleep, (message) => missing.push(message))).toBe(false);
        expect(missing).toEqual([POLARIS_STEP_UNAVAILABLE]);
    });

    it("asks before the first run of a new Polaris step and reports the first failure", async () => {
        const { runner, sleep } = fakes();
        let lines: readonly string[] = [];
        const actions = new DeviceActions({ read: async () => null, write: async () => undefined, confirm: async (_action, listed) => ((lines = listed), true), runner, sleep });
        expect(await actions.save({ id: "go", name: "Go", steps: [{ kind: "launcher", entry: "system:lock" }] })).toBe(true);
        expect(await actions.runWithReport("go")).toEqual({ outcome: "ran", message: null });
        expect(await actions.save({ id: "go", name: "Go", steps: [{ kind: "launcher", entry: "system:lock" }, { kind: "action", action: "deploy.restart", label: "Restart a service" }] })).toBe(true);
        lines = [];
        expect(await actions.runWithReport("go")).toEqual({ outcome: "failed", message: "You cannot do this in Polaris." });
        expect(lines).toContain("In Polaris: Restart a service");
    });
});
