/**
 * The native half of Polar's use of the computer, run for real on a CI machine:
 * the helpers compile and answer, and on Windows and Linux a window of the
 * test's own is looked at, clicked and typed into.
 *
 * It moves the mouse and types, so it runs only when POLARIS_NATIVE_PROBE is set
 * on a CI runner. Never set it on a computer somebody is using.
 */

import * as url from "node:url";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { spawnPowerShell } from "@/main/window-track";
import { macSystem } from "@/main/computer-control/macos";
import type { Picture } from "@/main/computer-control/pixels";
import { windowsSystem } from "@/main/computer-control/windows";
import { ComputerEngine } from "@/main/computer-control/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ComputerSystem } from "@/main/computer-control/system";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { hasAccessibilityBus, linuxSystem } from "@/main/computer-control/linux";
import type { ComputerAnswer } from "../../../../dashboard/packages/core/src/computer-control";

const probing = process.env["POLARIS_NATIVE_PROBE"] === "1" && process.env["CI"] === "true";
const here = path.dirname(url.fileURLToPath(import.meta.url));
const TYPED = "hello polaris ñ €";

// PowerShell is started hidden, and Windows hides the first window of a hidden
// program whatever it asks: shown again, it is on screen.
const FORM = String.raw`
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$form=New-Object Windows.Forms.Form
$form.Text='PolarisProbe';$form.TopMost=$true;$form.StartPosition='Manual';$form.Location='100,100';$form.Size='420,220'
$box=New-Object Windows.Forms.TextBox;$box.Location='20,20';$box.Width=360;$box.AccessibleName='Probe field'
$button=New-Object Windows.Forms.Button;$button.Location='20,80';$button.Size='160,40';$button.Text='Press me'
$box.add_TextChanged({[Console]::Out.WriteLine('text:'+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($box.Text)));[Console]::Out.Flush()})
$button.add_Click({[Console]::Out.WriteLine('pressed');[Console]::Out.Flush()})
$form.Controls.Add($box);$form.Controls.Add($button)
$form.add_Shown({$form.Hide();$form.Show();$form.Activate();[Console]::Out.WriteLine('ready');[Console]::Out.Flush()})
[Windows.Forms.Application]::Run($form)
`;

/** The test's own window, and what it says happened to it. */
function testWindow(child: ChildProcessWithoutNullStreams) {
    const seen: string[] = [];
    createInterface({ input: child.stdout }).on("line", (line) => seen.push(line.trim()));
    child.stderr.on("data", (data) => process.stderr.write(data));
    const until = async (check: () => boolean, what: string) => {
        for (let waited = 0; waited < 60_000; waited += 200) {
            if (check()) return;
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        throw new Error(`no ${what}; the window said ${JSON.stringify(seen)}`);
    };
    const text = () => {
        const last = seen.filter((line) => line.startsWith("text:")).at(-1);
        return last ? Buffer.from(last.slice(5), "base64").toString("utf8") : "";
    };
    return { child, seen, until, text };
}

function engineOn(system: ComputerSystem, platform: "win32" | "linux") {
    return new ComputerEngine({
        platform,
        own: [process.execPath],
        selfAddresses: () => [],
        enabled: () => true,
        eye: () => system.eye(),
        hands: () => system.hands(),
        kept: () => new Map(),
        keep: () => undefined,
        grants: () => [],
        forget: () => undefined,
        ask: async () => "once",
        startApps: () => system.startApps(),
        launch: (found) => system.launch(found),
        draw: () => undefined,
        indicator: () => undefined,
        now: Date.now,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    });
}

function scene(answer: ComputerAnswer) {
    if (!answer.ok) throw new Error(`refused: ${JSON.stringify(answer)}`);
    return answer;
}

/** Look, press the button, type into the field, and check the window felt both. */
async function useTheWindow(engine: ComputerEngine, window: ReturnType<typeof testWindow>) {
    const first = scene(await engine.run("probe", { kind: "look", app: "PolarisProbe", image: true }));
    const elements = first.scene!.elements;
    const button = elements.find((element) => element.name === "Press me");
    const field = elements.find((element) => element.name === "Probe field");
    expect(button, JSON.stringify(elements)).toBeDefined();
    expect(field, JSON.stringify(elements)).toBeDefined();

    scene(await engine.run("probe", { kind: "act", step: { action: "click", element: button!.id }, image: false }));
    await window.until(() => window.seen.includes("pressed"), "click");

    scene(await engine.run("probe", { kind: "look", app: "PolarisProbe", image: false }));
    const again = scene(await engine.run("probe", { kind: "look", app: "PolarisProbe", image: false })).scene!.elements;
    scene(await engine.run("probe", { kind: "act", step: { action: "type", element: again.find((element) => element.name === "Probe field")!.id, text: TYPED }, image: false }));
    await window.until(() => window.text() === TYPED, "typed text");
    await engine.run("probe", { kind: "end" });
    return first;
}

describe.runIf(probing && process.platform === "win32")("Windows helpers", () => {
    const system = windowsSystem({
        onEscape: () => undefined,
        onLost: () => undefined,
        menus: () => [process.env["ProgramData"]!],
        target: () => "",
        open: async () => undefined
    });
    let window: ReturnType<typeof testWindow>;

    beforeAll(async () => {
        window = testWindow(spawnPowerShell(FORM));
        await window.until(() => window.seen.includes("ready"), "test window");
    }, 120_000);
    afterAll(() => {
        system.close();
        window?.child.kill();
    });

    it("compiles the looking helper and answers windows, state, tree and capture", async () => {
        const eye = system.eye();
        const found = (await eye.windows()).find((each) => each.title === "PolarisProbe");
        expect(found).toBeDefined();
        const state = await eye.state();
        expect(state?.locked).toBe(false);
        // The input hooks are in place.
        expect(state?.personMs).toBeDefined();
        expect((await eye.tree(found!.handle)).map((element) => element.name)).toContain("Press me");
        const shot = await eye.capture(found!.bounds, 768, [found!.bounds], []);
        expect(shot?.data.length).toBeGreaterThan(500);
    }, 120_000);

    it("clicks and types into a window, and does not take itself for the person", async () => {
        await useTheWindow(engineOn(system, "win32"), window);
        expect((await system.eye().state())!.personMs).toBeGreaterThan(10_000);
    }, 180_000);
});

describe.runIf(probing && process.platform === "linux")("Linux under X11", () => {
    const pictures: Picture[] = [];
    const system = linuxSystem({
        onEscape: () => undefined,
        onLost: () => undefined,
        own: [process.execPath],
        encode: (picture) => {
            pictures.push(picture);
            return { data: "AAAA", width: picture.width, height: picture.height };
        }
    });
    let window: ReturnType<typeof testWindow>;

    beforeAll(async () => {
        // Before the window starts: the toolkit asks whether anybody reads it.
        expect(await hasAccessibilityBus()).toBe(true);
        window = testWindow(spawn("/usr/bin/python3", [path.join(here, "window.py")], { windowsHide: true, stdio: "pipe" }));
        await window.until(() => window.seen.includes("ready"), "test window");
        await new Promise((resolve) => setTimeout(resolve, 2_000));
    }, 120_000);
    afterAll(() => {
        system.close();
        window?.child.kill();
    });

    it("lists the window with its program, reads it and takes its picture", async () => {
        const eye = system.eye();
        const found = (await eye.windows()).find((each) => each.title === "PolarisProbe");
        expect(found?.path).toContain("python3");
        expect(await eye.state()).toMatchObject({ locked: false });
        expect((await eye.tree(found!.handle)).map((element) => element.name)).toContain("Press me");
        await eye.capture(found!.bounds, 768, [found!.bounds], []);
        const picture = pictures.at(-1)!;
        expect(picture.data.some((byte, index) => index % 4 !== 3 && byte !== 0)).toBe(true);
    }, 120_000);

    it("clicks and types into a window through XTEST, and does not take itself for the person", async () => {
        await useTheWindow(engineOn(system, "linux"), window);
        expect((await system.eye().state())!.personMs).toBeGreaterThan(10_000);
    }, 180_000);
});

describe.runIf(probing && process.platform === "darwin")("macOS helper, reading only", () => {
    // No input: a runner has not granted Accessibility to anything of ours.
    const system = macSystem({
        helper: path.join(here, "..", "..", "computer-helper", "stage", "computer-helper", "polaris-computer"),
        onEscape: () => undefined,
        onLost: () => undefined,
        grab: async () => [],
        encode: () => null,
        open: async () => undefined
    });
    afterAll(() => system.close());

    it("answers windows, state, tree and the installed apps", async () => {
        const eye = system.eye();
        const windows = await eye.windows();
        expect(windows.length).toBeGreaterThan(0);
        const state = await eye.state();
        expect(state?.screen.width).toBeGreaterThan(0);
        expect(Array.isArray(await eye.tree(windows[0]!.handle))).toBe(true);
        expect(Array.isArray(await eye.page(windows[0]!.handle))).toBe(true);
        expect((await system.startApps()).map((found) => found.path)).toContain("com.apple.TextEdit");
    }, 60_000);
});
