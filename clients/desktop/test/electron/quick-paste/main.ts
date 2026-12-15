/**
 * The launcher's Quick AI paste (BUG-0399) against real Chromium browsers on a
 * real Windows desktop: a browser is started on a page with a focused text
 * box, a window built the way the launcher's is comes up over it the way the
 * launcher key brings it up, and the answer is pasted back through the same
 * calls `launcher.ts` makes (`WindowsLister.front`, `maskAlt`, `paste`, the
 * asynchronous clipboard). The page reports what its text box holds, and
 * whether it has the focus, to a local server here.
 *
 * The launcher key is a real one: Alt+Space held with `globalShortcut` as the
 * app holds it, pressed on the desktop key by key, so the window comes up with
 * the foreground rights the hotkey gives and the browser sees the Alt go down.
 *
 * Cases, for every browser found (Chrome and Edge on a GitHub runner; Brave,
 * Comet, Vivaldi, Opera where installed):
 * - the window under the launcher is found with no hint (the look at open lost its race);
 * - with the hint, while the Enter that asked for the paste is still held: no
 *   new line lands and the text does;
 * - Alt let go at once, before the launcher has the focus: the paste still
 *   lands in the page, not on the browser's menu button;
 * - the old way (hide, wait 180 ms, press Ctrl+V) - recorded, not asserted.
 *
 * Opens visible windows and presses keys on the desktop it runs on: CI only
 * (`npm run test:electron:quick-paste`, Windows). Exits non-zero on the first
 * failed case.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { takeFocus } from "@/main/window-front";
import { handleOf } from "@/main/launcher-paste";
import { app, BrowserWindow, clipboard, globalShortcut } from "electron";
import { sharedWindowsLister } from "@/main/game-detect";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";

app.commandLine.appendSwitch("mute-audio");
app.setPath("userData", mkdtempSync(join(tmpdir(), "polaris-quick-paste-")));
// Each browser's launcher window is destroyed after its cases: the run goes on with none open.
app.on("window-all-closed", () => undefined);

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
    console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
    if (!ok) failures.push(name);
};
const note = (text: string) => console.log(`note  ${text}`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const PAGE = `<!doctype html><meta charset="utf-8"><title>Paste target</title>
<textarea id="t" autofocus style="width:90vw;height:70vh;font-size:16px"></textarea>
<script>
const t = document.getElementById("t");
const send = () => fetch("/report", { method: "POST", body: JSON.stringify({ value: t.value, focused: document.hasFocus() && document.activeElement === t }) })
    .then((r) => r.text()).then((cmd) => { if (cmd === "clear") { t.value = ""; t.focus(); } }).catch(() => {});
t.addEventListener("input", send);
addEventListener("focus", send);
addEventListener("blur", send);
setInterval(send, 100);
t.focus();
</script>`;

let state = { value: "", focused: false, seen: 0 };
let clearAsked = false;

const server = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/report") {
        let body = "";
        request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
        request.on("end", () => {
            try {
                const parsed = JSON.parse(body) as { value?: unknown; focused?: unknown; };
                state = { value: typeof parsed.value === "string" ? parsed.value : "", focused: parsed.focused === true, seen: Date.now() };
            } catch {
                // A torn report: the next one comes in 100 ms.
            }
            response.end(clearAsked ? "clear" : "");
            clearAsked = false;
        });
        return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(PAGE);
});

async function until(test: () => boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (test()) return true;
        await sleep(50);
    }
    return test();
}

async function clearBox(): Promise<boolean> {
    clearAsked = true;
    return until(() => !clearAsked && state.value === "", 3000);
}

const LOCAL = process.env.LOCALAPPDATA ?? "";
const BROWSERS: readonly { name: string; file: string; }[] = [
    { name: "Chrome", file: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" },
    { name: "Edge", file: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" },
    { name: "Brave", file: "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" },
    { name: "Comet", file: join(LOCAL, "Perplexity\\Comet\\Application\\comet.exe") },
    { name: "Vivaldi", file: join(LOCAL, "Vivaldi\\Application\\vivaldi.exe") },
    { name: "Opera", file: join(LOCAL, "Programs\\Opera\\opera.exe") }
];

/** A window made the way the launcher's is (`launcher.ts` `create`), over a page with a field. */
function launcherWindow(): BrowserWindow {
    const made = new BrowserWindow({
        show: false,
        frame: false,
        transparent: true,
        hasShadow: false,
        thickFrame: false,
        roundedCorners: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        title: "Polaris search",
        backgroundColor: "#00000000",
        width: 700,
        height: 300,
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }
    });
    made.setAlwaysOnTop(true, "pop-up-menu");
    made.removeMenu();
    made.on("focus", () => made.webContents.focus());
    void made.loadURL("data:text/html,<input autofocus style='width:90%25;font-size:20px' value='Quick AI'>");
    return made;
}

/** Press and hold a key in another process for `ms`, as a person still holding it would; resolves once it is down. */
function holdKey(vk: number, scan: number, ms: number): Promise<ChildProcess> {
    const script = [
        "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class HoldKey{[DllImport(\"user32.dll\")]public static extern void keybd_event(byte v,byte s,uint f,UIntPtr e);}'",
        `[HoldKey]::keybd_event(${vk},${scan},0,[UIntPtr]::Zero); 'down'; Start-Sleep -Milliseconds ${ms}; [HoldKey]::keybd_event(${vk},${scan},2,[UIntPtr]::Zero); 'up'`
    ].join("\n");
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the key was never pressed")), 30_000);
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (text: string) => {
            if (text.includes("down")) {
                clearTimeout(timer);
                resolve(child);
            }
        });
        child.on("error", reject);
    });
}

const exited = (child: ChildProcess) => new Promise<void>((done) => (child.exitCode !== null ? done() : child.once("exit", () => done())));

/**
 * Test-only look at the desktop, from a PowerShell of its own: the window in
 * front (handle, class, process) and the browser window whose title starts
 * with "Paste target". With `front`, that browser window is first brought to
 * the front, attached to the window in front - the setup, so the browser really
 * is the window in front (a page can report focus inside a browser that
 * Windows never made the foreground window).
 */
function desktop(bring: boolean | "order"): Promise<string> {
    const source = [
        "using System;using System.Text;using System.Threading;using System.Runtime.InteropServices;public static class DeskLook{",
        "public delegate bool Each(IntPtr w,IntPtr l);[DllImport(\"user32.dll\")]static extern bool EnumWindows(Each f,IntPtr l);",
        "[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr w,StringBuilder s,int n);",
        "[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr w,StringBuilder s,int n);",
        "[DllImport(\"user32.dll\")]static extern bool IsWindowVisible(IntPtr w);[DllImport(\"user32.dll\")]static extern IntPtr GetForegroundWindow();",
        "[DllImport(\"user32.dll\")]static extern bool SetForegroundWindow(IntPtr w);[DllImport(\"user32.dll\")]static extern bool BringWindowToTop(IntPtr w);",
        "[DllImport(\"user32.dll\")]static extern uint GetWindowThreadProcessId(IntPtr w,out uint p);[DllImport(\"user32.dll\")]static extern bool AttachThreadInput(uint a,uint b,bool f);",
        "[DllImport(\"kernel32.dll\")]static extern uint GetCurrentThreadId();",
        "[DllImport(\"user32.dll\")]static extern IntPtr GetTopWindow(IntPtr w);[DllImport(\"user32.dll\")]static extern IntPtr GetWindow(IntPtr w,uint c);[DllImport(\"user32.dll\")]static extern int GetWindowLong(IntPtr w,int i);",
        "public static string Order(){var o=new StringBuilder();int n=0;for(var w=GetTopWindow(IntPtr.Zero);w!=IntPtr.Zero&&n<8;w=GetWindow(w,2)){if(!IsWindowVisible(w))continue;n++;o.Append(\" #\"+n+\" \"+Say(w)+\" ex=\"+GetWindowLong(w,-20).ToString(\"X\"));}return o.ToString();}",
        "static string Say(IntPtr w){if(w==IntPtr.Zero)return \"0\";var c=new StringBuilder(128);GetClassName(w,c,128);var t=new StringBuilder(128);GetWindowText(w,t,128);uint p;GetWindowThreadProcessId(w,out p);string n=\"?\";try{n=System.Diagnostics.Process.GetProcessById((int)p).ProcessName;}catch{}return w.ToInt64()+\" \"+n+\" \"+c+\" [\"+t+\"]\";}",
        "static bool Titled(IntPtr w){var t=new StringBuilder(256);GetWindowText(w,t,256);return t.ToString().StartsWith(\"Paste target\");}",
        "public static string Run(bool bring){IntPtr page=Titled(GetForegroundWindow())?GetForegroundWindow():IntPtr.Zero;if(page==IntPtr.Zero)EnumWindows((w,l)=>{if(!IsWindowVisible(w))return true;var t=new StringBuilder(256);GetWindowText(w,t,256);if(t.ToString().StartsWith(\"Paste target\")){page=w;return false;}return true;},IntPtr.Zero);",
        "var before=Say(GetForegroundWindow());if(bring&&page!=IntPtr.Zero){uint p;uint ft=GetWindowThreadProcessId(GetForegroundWindow(),out p);uint me=GetCurrentThreadId();bool a=ft!=0&&ft!=me&&AttachThreadInput(me,ft,true);BringWindowToTop(page);SetForegroundWindow(page);if(a)AttachThreadInput(me,ft,false);Thread.Sleep(300);}",
        "return \"front-before=\"+before+\" | page=\"+Say(page)+\" | front-now=\"+Say(GetForegroundWindow())+\" | page-is-front=\"+(page!=IntPtr.Zero&&GetForegroundWindow()==page);}}"
    ].join("");
    const call = bring === "order" ? "[DeskLook]::Order()" : `[DeskLook]::Run($${bring ? "true" : "false"})`;
    const script = `Add-Type -TypeDefinition '${source}'\n${call}`;
    return new Promise((resolve) => {
        const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
        let out = "";
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (text: string) => (out += text));
        child.stderr.resume();
        child.on("exit", () => resolve(out.trim()));
        child.on("error", () => resolve("look failed"));
    });
}

/** Bring the launcher up over the browser the way the key does, with the look at what is in front first. */
/** What the launcher key's handler does here, as `toggleLauncher` does: look at what is in front, mask Alt, show. */
let onKey: (() => void) | null = null;
let lastHint: Promise<bigint> = Promise.resolve(0n);

/**
 * Press Alt+Space on the desktop the way a person does (Alt down, Space down
 * and up, Alt up `altUpAfterMs` later), held by `globalShortcut` exactly as the
 * app holds its launcher key: Windows hands the foreground to the process that
 * owns the hotkey, which a window shown without one never gets.
 */
async function pressLauncherKey(launcher: BrowserWindow, altUpAfterMs: number): Promise<boolean> {
    let fired = false;
    onKey = () => {
        fired = true;
        const lister = sharedWindowsLister();
        lastHint = lister.front();
        void lister.maskAlt();
        takeFocus(launcher, "win32", "pop-up-menu");
    };
    const script = [
        "Add-Type -TypeDefinition 'using System;using System.Threading;using System.Runtime.InteropServices;public static class PressKey{[DllImport(\"user32.dll\")]static extern void keybd_event(byte v,byte s,uint f,UIntPtr e);",
        `public static void Run(int gap){keybd_event(18,0x38,0,UIntPtr.Zero);Thread.Sleep(30);keybd_event(32,0x39,0,UIntPtr.Zero);Thread.Sleep(30);keybd_event(32,0x39,2,UIntPtr.Zero);if(gap>0)Thread.Sleep(gap);keybd_event(18,0x38,2,UIntPtr.Zero);}}'`,
        `[PressKey]::Run(${altUpAfterMs})`
    ].join("\n");
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: "ignore" });
    await exited(child);
    const shown = await until(() => fired && launcher.isFocused() && !state.focused, 3000);
    onKey = null;
    return shown;
}

async function pasteBack(launcher: BrowserWindow, hint: bigint, text: string) {
    await clipboard.writeText(text);
    note(`z-order before the paste:${await desktop("order")}`);
    const result = await sharedWindowsLister().paste(hint, handleOf(launcher.getNativeWindowHandle()));
    launcher.hide();
    const front = await sharedWindowsLister().front();
    note(`paste: result=${result} hint=${hint} front-after=${front} page-focused=${state.focused} clipboard-ok=${(await clipboard.readText()) === text} | ${await desktop(false)}`);
    return result;
}

async function oneBrowser(name: string, file: string, url: string): Promise<void> {
    const profile = mkdtempSync(join(tmpdir(), `polaris-quick-paste-${name.toLowerCase()}-`));
    const browser = spawn(
        file,
        [`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-sync", "--mute-audio", "--disable-features=Translate,msEdgeWelcomePage", "--window-position=80,80", "--window-size=1000,700", "--new-window", url],
        { windowsHide: true, stdio: "ignore" }
    );
    const launcher = launcherWindow();
    try {
        state = { value: "", focused: false, seen: 0 };
        await until(() => state.seen > 0, 20_000);
        await sleep(1000);
        note(`${name}: desktop at load: ${await desktop(false)}`);
        // Setup: the browser must really be the window in front, as it is when somebody presses the launcher key in it.
        const setup = await desktop(true);
        note(`${name}: setup: ${setup}`);
        const ready = setup.endsWith("page-is-front=True") && (await until(() => state.focused, 5000));
        check(`${name}: the page loaded with its text box focused`, ready, `seen=${state.seen > 0} focused=${state.focused}`);
        if (!ready) return;

        // 1. The launcher key, Alt let go after 150 ms; no hint (the look at open lost its race): the window under the launcher.
        const first = "Quick AI answer one - plain text, 2 + 2 = 4.";
        check(`${name}: Alt+Space brought the launcher up over the page`, await pressLauncherKey(launcher, 150), `focused=${launcher.isFocused()}`);
        const r1 = await pasteBack(launcher, 0n, first);
        check(`${name}: the paste call answers sent with no hint`, r1 === "sent", r1);
        check(`${name}: the answer landed in the text box (window found under the launcher)`, await until(() => state.value === first, 3000), JSON.stringify(state.value.slice(0, 80)));
        check(`${name}: the page has its focus back`, await until(() => state.focused, 2000));

        // 2. With the look at open, Enter still held from asking for the paste.
        await clearBox();
        const second = "Second answer\nwith two lines.";
        check(`${name}: the launcher came up again`, await pressLauncherKey(launcher, 150));
        const hint = await lastHint;
        note(`${name}: the look at open named ${hint}`);
        const enter = await holdKey(13, 0x1c, 400);
        const r2 = await pasteBack(launcher, hint, second);
        await exited(enter);
        check(`${name}: the paste waited for Enter and answers sent`, r2 === "sent", r2);
        // Text areas keep CRLF as LF.
        check(`${name}: exactly the answer landed, no extra new line from the held Enter`, await until(() => state.value === second, 3000), JSON.stringify(state.value.slice(0, 80)));

        // 3. Alt let go at once, before the launcher can take it: the browser sees the Alt come up.
        await clearBox();
        const third = "Third answer after a quick Alt.";
        check(`${name}: the launcher came up with Alt let go at once`, await pressLauncherKey(launcher, 0));
        const r3 = await pasteBack(launcher, await lastHint, third);
        check(`${name}: pasted into the page after a quick Alt`, r3 === "sent" && (await until(() => state.value === third, 3000)), `${r3} ${JSON.stringify(state.value.slice(0, 80))}`);

        // 4. The old way, for the record: hide, wait 180 ms, Ctrl+V.
        await clearBox();
        const legacy = "Old way.";
        if (await pressLauncherKey(launcher, 150)) {
            await clipboard.writeText(legacy);
            launcher.hide();
            await sleep(180);
            await sharedWindowsLister().sendKeys([0x11, 0x56]);
            const landed = await until(() => state.value === legacy, 2000);
            note(`${name}: the old hide-then-Ctrl+V landed: ${landed} | ${await desktop(false)}`);
        }
    } finally {
        launcher.destroy();
        browser.kill();
        await sleep(1000);
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
}

app.whenReady().then(async () => {
    try {
        await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
        const address = server.address();
        const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;
        check("the launcher key is held", globalShortcut.register("Alt+Space", () => onKey?.()));
        const found = BROWSERS.filter((browser) => existsSync(browser.file));
        note(`browsers found: ${found.map((browser) => browser.name).join(", ") || "none"}`);
        note(`not installed here, not exercised: ${BROWSERS.filter((browser) => !found.includes(browser)).map((browser) => browser.name).join(", ") || "none"}`);
        check("at least one Chromium browser to paste into", found.length > 0);
        for (const browser of found) await oneBrowser(browser.name, browser.file, url);
    } catch (caught) {
        check("the run finished", false, caught instanceof Error ? caught.message : String(caught));
    } finally {
        sharedWindowsLister().stop();
        server.close();
        console.log(failures.length ? `${failures.length} case(s) failed` : "every case passed");
        app.exit(failures.length ? 1 : 0);
    }
});
