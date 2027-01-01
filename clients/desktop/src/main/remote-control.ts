/**
 * Somebody watching this computer's screen in a call controlling it, after its
 * owner allowed it in the call (the page asks; nothing here starts on its own).
 *
 * - Input arrives from the page that is sharing, already decrypted from the
 *   end-to-end session (`dashboard: lib/chat/call-control`), is checked again
 *   here (`parseControlBatch`) and typed by one PowerShell helper that compiles
 *   a small `SendInput` caller - the same no-binary approach as the keyboard
 *   hook. Pointer positions are fractions of the shared screen, mapped onto that
 *   screen only.
 * - While control lasts, an indicator stays on top of every window: who is in
 *   control, a Stop button, and a key that stops it (Ctrl+Alt+End) that works
 *   whatever window is in front. The indicator is kept out of the share itself.
 * - Control ends on Stop, the key, the page asking, the share ending or
 *   changing screen, the page navigating or closing, or the helper dying; every
 *   key and button still held is let go first.
 *
 * Windows only today: the helper needs `SendInput`. Elsewhere `available`
 * answers false and the call does not offer control of this computer.
 */

import { CHANNELS } from "@/shared/bridge";
import { createInterface } from "node:readline";
import { holdGlobalKey } from "@/main/call-hotkeys";
import { hideFromSharing, sharedSource } from "@/main/screen-share";
import { spawnPowerShell, type SpawnTracker } from "@/main/window-track";
import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent, type WebContents } from "electron";
import {
    HeldInput,
    helperLine,
    indicatorHtml,
    parseControlBatch,
    parseControlStart,
    type ControlInput,
    type ControlStopReason,
    type PixelRect
} from "@/shared/remote-control";

const HELPER_TYPE = "PolarisInput";

/** C# 5, no single quote: it goes inside a single-quoted PowerShell string. */
export const INPUT_HELPER_SOURCE = [
    "using System;using System.Runtime.InteropServices;",
    `public static class ${HELPER_TYPE}{`,
    "[StructLayout(LayoutKind.Sequential)]struct MI{public int dx,dy;public uint data,flags,time;public IntPtr extra;}",
    "[StructLayout(LayoutKind.Sequential)]struct KI{public ushort vk,scan;public uint flags,time;public IntPtr extra;public uint pad1,pad2;}",
    "[StructLayout(LayoutKind.Explicit)]struct IN{[FieldOffset(0)]public uint type;[FieldOffset(8)]public MI mi;[FieldOffset(8)]public KI ki;}",
    "[DllImport(\"user32.dll\",SetLastError=true)]static extern uint SendInput(uint n,IN[] inputs,int size);",
    "[DllImport(\"user32.dll\")]static extern int GetSystemMetrics(int i);",
    "[DllImport(\"user32.dll\")]static extern bool SetProcessDpiAwarenessContext(IntPtr v);",
    "static void Send(IN i){var a=new IN[]{i};if(SendInput(1,a,Marshal.SizeOf(typeof(IN)))==0)Console.Out.WriteLine(\"failed\");}",
    "static void Mouse(int dx,int dy,uint data,uint flags){IN i=new IN();i.type=0;i.mi.dx=dx;i.mi.dy=dy;i.mi.data=data;i.mi.flags=flags;Send(i);}",
    "public static void Run(){try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}Console.Out.WriteLine(\"ready\");Console.Out.Flush();string line;",
    "while((line=Console.In.ReadLine())!=null){string[] p=line.Trim().Split((char)32);try{",
    "if(p[0]==\"m\"&&p.Length==3){int vx=GetSystemMetrics(76),vy=GetSystemMetrics(77),vw=GetSystemMetrics(78),vh=GetSystemMetrics(79);",
    "long x=long.Parse(p[1]),y=long.Parse(p[2]);if(vw<2||vh<2)continue;",
    "Mouse((int)((x-vx)*65535/(vw-1)),(int)((y-vy)*65535/(vh-1)),0,0x0001|0x8000|0x4000);}",
    "else if(p[0]==\"b\"&&p.Length==3){int b=int.Parse(p[1]);bool d=p[2]==\"d\";",
    "uint f=b==0?(d?0x0002u:0x0004u):b==1?(d?0x0020u:0x0040u):(d?0x0008u:0x0010u);Mouse(0,0,0,f);}",
    "else if(p[0]==\"w\"&&p.Length==3){int v=int.Parse(p[1]),h=int.Parse(p[2]);if(v!=0)Mouse(0,0,(uint)v,0x0800);if(h!=0)Mouse(0,0,(uint)h,0x1000);}",
    "else if(p[0]==\"u\"&&p.Length==2){IN i=new IN();i.type=1;i.ki.scan=(ushort)int.Parse(p[1]);i.ki.flags=0x0004;Send(i);i.ki.flags=0x0006;Send(i);}",
    "else if(p[0]==\"k\"&&p.Length==4){IN i=new IN();i.type=1;i.ki.scan=(ushort)int.Parse(p[1]);",
    "i.ki.flags=0x0008|(p[2]==\"1\"?0x0001u:0u)|(p[3]==\"u\"?0x0002u:0u);Send(i);}",
    "}catch(Exception){}Console.Out.Flush();}}}"
].join("");

export function inputHelperScript(): string {
    return `Add-Type -TypeDefinition '${INPUT_HELPER_SOURCE}'; [${HELPER_TYPE}]::Run()`;
}

/** The key that stops control from anywhere, as an accelerator and as people read it. */
export const STOP_ACCELERATOR = "CommandOrControl+Alt+End";
export const STOP_KEYS = "Ctrl+Alt+End";

/** The helper process and what it holds down, for whoever is allowed to type. */
export interface InputDriver {
    apply(events: readonly ControlInput[], screen: PixelRect): void;
    /** Type characters as they are, whatever the keyboard layout. */
    text(value: string): void;
    /** Let go of every key and button still held. */
    release(screen: PixelRect): void;
    close(screen: PixelRect): void;
}

/**
 * Start typing for a remote controller, with Ctrl+Alt+End held as the way out.
 * Null when the key cannot be held; `ended` is called once if the key is pressed
 * or the helper dies.
 */
export function startInputDriver(ended: (reason: "hotkey" | "helper-failed") => void, start: SpawnTracker = spawnPowerShell): InputDriver | null {
    let closed = false;
    const fail = (reason: "hotkey" | "helper-failed") => {
        if (!closed) ended(reason);
    };
    const releaseKey = holdGlobalKey(STOP_ACCELERATOR, () => fail("hotkey"));
    if (!releaseKey) return null;
    const helper = start(inputHelperScript());
    const lines = createInterface({ input: helper.stdout });
    lines.on("line", (line) => {
        if (line.trim() === "failed") fail("helper-failed");
    });
    helper.stdin.on("error", () => undefined);
    helper.once("exit", () => fail("helper-failed"));
    helper.once("error", () => fail("helper-failed"));
    const held = new HeldInput();
    const write = (event: ControlInput, area: PixelRect) => {
        if (helper.stdin.writable) helper.stdin.write(`${helperLine(event, area)}\n`);
    };
    const release = (area: PixelRect) => {
        for (const up of held.release()) write(up, area);
    };
    return {
        apply(events, area) {
            if (closed) return;
            for (const event of events) {
                held.note(event);
                write(event, area);
            }
        },
        text(value) {
            if (closed || !helper.stdin.writable) return;
            // A line break is the Enter key: as a character most apps ignore it.
            for (let at = 0; at < value.length; at += 1) {
                const unit = value.charCodeAt(at);
                if (unit === 13) continue;
                if (unit === 10) helper.stdin.write("k 28 0 d\nk 28 0 u\n");
                else helper.stdin.write(`u ${unit}\n`);
            }
        },
        release,
        close(area) {
            if (closed) return;
            release(area);
            closed = true;
            lines.close();
            releaseKey();
            helper.stdin.end();
            setTimeout(() => {
                if (helper.exitCode === null) helper.kill();
            }, 2_000).unref?.();
        }
    };
}

interface Control {
    readonly sender: WebContents;
    readonly sourceId: string;
    readonly screen: PixelRect;
    readonly driver: InputDriver;
    readonly indicator: BrowserWindow | null;
    readonly detach: () => void;
}

let active: Control | null = null;

/** The shared screen's rectangle in physical pixels, or null when what is shared is not a whole screen. */
function sharedScreen(): { sourceId: string; rect: PixelRect; dip: Electron.Rectangle; } | null {
    const source = sharedSource();
    if (!source || !source.id.startsWith("screen:")) return null;
    const display = screen.getAllDisplays().find((each) => String(each.id) === source.displayId);
    if (!display) return null;
    const rect = process.platform === "win32" ? screen.dipToScreenRect(null, display.bounds) : display.bounds;
    return { sourceId: source.id, rect, dip: display.bounds };
}

/** End control, letting go of everything held first, and tell the page why. */
export function stopControl(reason: ControlStopReason): void {
    const control = active;
    if (!control) return;
    active = null;
    control.driver.close(control.screen);
    control.detach();
    if (control.indicator && !control.indicator.isDestroyed()) control.indicator.destroy();
    if (!control.sender.isDestroyed()) control.sender.send(CHANNELS.remoteControlStopped, reason);
}

function showIndicator(text: NonNullable<ReturnType<typeof parseControlStart>>, area: Electron.Rectangle, hotkey: string | null): BrowserWindow {
    const width = Math.min(560, Math.max(320, area.width - 40));
    const indicator = new BrowserWindow({
        width,
        height: 40,
        x: Math.round(area.x + (area.width - width) / 2),
        y: area.y + 8,
        frame: false,
        resizable: false,
        movable: true,
        minimizable: false,
        maximizable: false,
        closable: false,
        skipTaskbar: true,
        focusable: false,
        alwaysOnTop: true,
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    });
    indicator.setAlwaysOnTop(true, "screen-saver");
    indicator.setVisibleOnAllWorkspaces(true);
    indicator.setContentProtection(true);
    hideFromSharing(indicator);
    indicator.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (url === "polaris-control:stop") stopControl("indicator");
    });
    indicator.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    void indicator.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(indicatorHtml(text, hotkey))}`);
    indicator.once("ready-to-show", () => indicator.showInactive());
    return indicator;
}

/** Start control for the page in `sender`; false when this computer cannot be controlled now. */
export function startControl(sender: WebContents, raw: unknown, start: SpawnTracker = spawnPowerShell): boolean {
    const text = parseControlStart(raw);
    const shared = sharedScreen();
    if (!text || !shared || process.platform !== "win32") return false;
    if (active) stopControl("stopped");
    const driver = startInputDriver((reason) => stopControl(reason), start);
    if (!driver) return false;
    const gone = () => stopControl("stopped");
    const navigated = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
        if (isMainFrame && !isInPlace) stopControl("stopped");
    };
    sender.once("destroyed", gone);
    sender.on("did-start-navigation", navigated);
    active = {
        sender,
        sourceId: shared.sourceId,
        screen: shared.rect,
        driver,
        indicator: showIndicator(text, shared.dip, STOP_KEYS),
        detach: () => {
            if (sender.isDestroyed()) return;
            sender.off("destroyed", gone);
            sender.off("did-start-navigation", navigated);
        }
    };
    return true;
}

/** Type a batch of the controller's input; false when control is not on for this page. */
export function controlInput(sender: WebContents, raw: unknown): boolean {
    const control = active;
    if (!control || control.sender !== sender) return false;
    // The share ended or moved to another screen: what the controller sees is no longer this.
    if (sharedSource()?.id !== control.sourceId) {
        stopControl("share-ended");
        return false;
    }
    const events = parseControlBatch(raw);
    if (!events) return false;
    control.driver.apply(events, control.screen);
    return true;
}

export function registerRemoteControlIpc(allowed: (event: IpcMainInvokeEvent) => boolean): void {
    ipcMain.handle(CHANNELS.remoteControlAvailable, (event): boolean => allowed(event) && process.platform === "win32" && sharedScreen() !== null);
    ipcMain.handle(CHANNELS.remoteControlStart, (event, raw: unknown): boolean => allowed(event) && startControl(event.sender, raw));
    ipcMain.handle(CHANNELS.remoteControlInput, (event, raw: unknown): boolean => allowed(event) && controlInput(event.sender, raw));
    ipcMain.handle(CHANNELS.remoteControlStop, (event): boolean => {
        if (!allowed(event) || active?.sender !== event.sender) return false;
        stopControl("stopped");
        return true;
    });
}
