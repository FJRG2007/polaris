/**
 * "Paste to active app" for the launcher's Quick AI answer, as Raycast's
 * primary action is (https://manual.raycast.com/ai/quick-ai): the text goes on
 * the clipboard and the system's paste keys are pressed in the program that
 * was in front before the launcher came up.
 *
 * - Windows: one compiled call (`PASTE_SOURCE`) in the app's open PowerShell
 *   (`game-detect.ts`) does the whole hand-back, so nothing can slip in between
 *   its steps: it finds the window the launcher was opened over, waits for the
 *   keys the person is still holding (the Enter that asked for the paste, Alt,
 *   Shift, the Windows key) to come up, brings that window back to the front,
 *   checks it really is in front, and only then sends Ctrl+V with `SendInput`
 *   in one batch, scan codes included. Hiding the launcher and hoping Windows
 *   activates the right window, then pressing the keys blind after a fixed
 *   delay, is what failed in Chromium browsers (see docs/bugs BUG-0399).
 * - macOS: Cmd+V through System Events, which needs the Accessibility
 *   permission; refused without it, and the text stays on the clipboard.
 * - Linux: `xdotool` when it is installed (X11); otherwise the text stays on
 *   the clipboard.
 *
 * Anything but `sent` leaves the text on the clipboard and is said to the
 * person in a system notice (`pasteFailureText`): the launcher is already put
 * away by then, so a message drawn in it would never be seen.
 */

import { execFile } from "node:child_process";

/** Longest text pasted: what one Quick AI answer may be. */
export const PASTE_MAX = 20_000;
/** How long the program behind gets to take the focus back before the keys are pressed (macOS, Linux). */
export const FOCUS_BACK_MS = 180;

/**
 * What one paste came to.
 * - `sent`: the window was in front and took the keys.
 * - `none`: no window to go back to (only the desktop behind the launcher).
 * - `held`: keys were still held down after two seconds; pressing Ctrl+V over
 *   them would have been another shortcut (Win+Ctrl+V, Alt+Ctrl+V).
 * - `focus`: Windows did not let that window come back to the front.
 * - `blocked`: Windows refused the keys (a program running as administrator).
 * - `unavailable`: the paste call could not be compiled here (a locked-down PowerShell).
 * - `failed`: anything else - the shell did not answer, the keys could not be pressed.
 */
export const PASTE_RESULTS = ["sent", "none", "held", "focus", "blocked", "unavailable", "failed"] as const;
export type PasteResult = (typeof PASTE_RESULTS)[number];

/** The result the shell wrote, or `failed` for anything else. */
export function pasteResultOf(text: string): PasteResult {
    const word = text.trim();
    return (PASTE_RESULTS as readonly string[]).includes(word) ? (word as PasteResult) : "failed";
}

/** What the notice says when the answer could not be pasted; null when it was. */
export function pasteFailureText(result: PasteResult, platform: NodeJS.Platform = process.platform): string | null {
    const keys = platform === "darwin" ? "Cmd+V" : "Ctrl+V";
    const fallback = `The answer is on the clipboard: press ${keys} where you want it.`;
    switch (result) {
        case "sent":
            return null;
        case "none":
            return `There was no window behind the search to paste into. ${fallback}`;
        case "held":
            return `Keys were still held down, so nothing was pressed. ${fallback}`;
        case "focus":
            return `Windows did not let the window you were in come back to the front. ${fallback}`;
        case "blocked":
            return `Windows blocked the keys, which happens when that program runs as administrator. ${fallback}`;
        case "unavailable":
            return `This computer does not let Polaris press keys in other programs. ${fallback}`;
        case "failed":
            return platform === "darwin"
                ? `Polaris needs the Accessibility permission (System Settings > Privacy & Security) to paste. ${fallback}`
                : `Polaris could not press the paste keys. ${fallback}`;
    }
}

/** The name the paste call is compiled under in the open shell. */
export const PASTE_TYPE = "PolarisPaste";

/**
 * The Windows hand-back, compiled once per shell on first use. One line with
 * no single quote in it, since it travels inside one.
 *
 * - `Front()`: the window in front now, asked as the launcher opens so the
 *   paste knows where it came from. Asked in a race with the launcher's own
 *   show, so it may name the launcher; `Paste` then ignores it.
 * - `Mask()`: while Alt is held, a tap of Ctrl - AutoHotkey's menu mask for
 *   the same reason; Chromium ignores the unassigned 0xE8 - so the browser that saw Alt go down
 *   does not take the Alt of Alt+Space as a lone Alt and move its focus to its
 *   menu button, where the pasted text would then land.
 * - `Paste(hint, self)`: the window to go back to is `hint` when it is a usable
 *   window other than the launcher (`self`); otherwise the first usable window
 *   under the launcher, an ordinary one before an always-on-top one. Usable:
 *   visible, not minimized, not cloaked, not a tool or no-activate window, not
 *   the desktop or the taskbar.
 *
 * Bringing a window to the front from a process that is not in front is
 * refused by Windows' foreground lock unless its input is attached to the
 * window in front; the call attaches to it (and to the target) for the switch.
 */
export const PASTE_SOURCE = [
    "using System;using System.Text;using System.Threading;using System.Runtime.InteropServices;",
    `public static class ${PASTE_TYPE}{`,
    "[DllImport(\"user32.dll\")]static extern IntPtr GetForegroundWindow();",
    "[DllImport(\"user32.dll\")]static extern bool SetForegroundWindow(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern bool BringWindowToTop(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern bool IsWindow(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern bool IsWindowVisible(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern bool IsIconic(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern uint GetWindowThreadProcessId(IntPtr w,IntPtr p);",
    "[DllImport(\"user32.dll\")]static extern bool AttachThreadInput(uint a,uint b,bool f);",
    "[DllImport(\"kernel32.dll\")]static extern uint GetCurrentThreadId();",
    "[DllImport(\"user32.dll\")]static extern IntPtr GetAncestor(IntPtr w,uint f);",
    "[DllImport(\"user32.dll\")]static extern IntPtr GetWindow(IntPtr w,uint c);",
    "[DllImport(\"user32.dll\")]static extern int GetWindowLong(IntPtr w,int i);",
    "[DllImport(\"user32.dll\")]static extern bool GetWindowRect(IntPtr w,out Box b);",
    "[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr w,StringBuilder s,int n);",
    "[DllImport(\"user32.dll\")]static extern short GetAsyncKeyState(int k);",
    "[DllImport(\"user32.dll\")]static extern uint MapVirtualKey(uint c,uint t);",
    "[DllImport(\"user32.dll\")]static extern uint SendInput(uint n,Input[] i,int s);",
    "[DllImport(\"dwmapi.dll\")]static extern int DwmGetWindowAttribute(IntPtr w,uint a,out uint v,uint s);",
    "[StructLayout(LayoutKind.Sequential)]public struct Box{public int L,T,R,B;}",
    // INPUT's union is as large as its largest member, MOUSEINPUT: without it SendInput is handed the wrong size and refuses every key.
    "[StructLayout(LayoutKind.Sequential)]public struct Mouse{public int X,Y;public uint Data,Flags,Time;public IntPtr Extra;}",
    "[StructLayout(LayoutKind.Sequential)]public struct Key{public ushort Vk,Scan;public uint Flags,Time;public IntPtr Extra;}",
    "[StructLayout(LayoutKind.Explicit)]public struct Union{[FieldOffset(0)]public Mouse M;[FieldOffset(0)]public Key K;}",
    "[StructLayout(LayoutKind.Sequential)]public struct Input{public uint Type;public Union U;}",
    // Enter (the key that asked for the paste), Shift, Ctrl, Alt, both Windows keys.
    "static readonly int[] Held={13,16,17,18,91,92};",
    "static IntPtr Root(IntPtr w){return w==IntPtr.Zero?w:GetAncestor(w,2);}",
    "static bool Down(int k){return (GetAsyncKeyState(k)&0x8000)!=0;}",
    "static bool Up(int ms){var end=Environment.TickCount+ms;while(true){var any=false;foreach(var k in Held)if(Down(k))any=true;if(!any)return true;if(Environment.TickCount-end>=0)return false;Thread.Sleep(10);}}",
    "static bool Usable(IntPtr w){if(w==IntPtr.Zero||!IsWindow(w)||!IsWindowVisible(w)||IsIconic(w))return false;int x=GetWindowLong(w,-20);",
    "if(((x&0x80)!=0&&(x&0x40000)==0)||(x&0x08000000)!=0)return false;uint c;if(DwmGetWindowAttribute(w,14,out c,4)!=0)c=0;if(c!=0)return false;",
    "Box b;if(!GetWindowRect(w,out b)||b.R-b.L<2||b.B-b.T<2)return false;var s=new StringBuilder(64);GetClassName(w,s,64);var k=s.ToString();",
    "return k!=\"Progman\"&&k!=\"WorkerW\"&&k!=\"Shell_TrayWnd\"&&k!=\"Shell_SecondaryTrayWnd\";}",
    "static IntPtr Pick(IntPtr hint,IntPtr self){var me=Root(self);if(hint!=IntPtr.Zero&&Root(hint)!=me&&Usable(Root(hint)))return Root(hint);if(self==IntPtr.Zero)return IntPtr.Zero;",
    "IntPtr top=IntPtr.Zero;for(var w=GetWindow(self,2);w!=IntPtr.Zero;w=GetWindow(w,2)){if(w==me||Root(w)!=w||!Usable(w))continue;if((GetWindowLong(w,-20)&8)==0)return w;if(top==IntPtr.Zero)top=w;}return top;}",
    "static bool Bring(IntPtr t){if(Root(GetForegroundWindow())==t)return true;var fg=GetForegroundWindow();uint me=GetCurrentThreadId();",
    "uint ft=fg==IntPtr.Zero?0:GetWindowThreadProcessId(fg,IntPtr.Zero);",
    // Attached to the window in front only: attaching to the target too and letting go leaves its thread with no focus window, and the keys go nowhere.
    "bool a=ft!=0&&ft!=me&&AttachThreadInput(me,ft,true);",
    "try{BringWindowToTop(t);SetForegroundWindow(t);}finally{if(a)AttachThreadInput(me,ft,false);}",
    "var end=Environment.TickCount+1000;while(Root(GetForegroundWindow())!=t){if(Environment.TickCount-end>=0)return false;Thread.Sleep(10);}return true;}",
    "static Input K(int vk,bool up){var i=new Input();i.Type=1;i.U.K.Vk=(ushort)vk;i.U.K.Scan=(ushort)MapVirtualKey((uint)vk,0);i.U.K.Flags=up?2u:0u;return i;}",
    "static uint Send(Input[] keys){return SendInput((uint)keys.Length,keys,Marshal.SizeOf(typeof(Input)));}",
    "public static long Front(){return GetForegroundWindow().ToInt64();}",
    "public static string Mask(){if(!Down(18))return \"free\";return Send(new[]{K(17,false),K(17,true)})==2?\"masked\":\"blocked\";}",
    "public static string Paste(long hint,long self){var t=Pick(new IntPtr(hint),new IntPtr(self));if(t==IntPtr.Zero)return \"none\";",
    "if(!Up(2000))return \"held\";if(!Bring(t))return \"focus\";",
    // The window takes the focus back to its own field (a browser restores the page's) before any key arrives.
    "Thread.Sleep(60);if(Root(GetForegroundWindow())!=t)return \"focus\";if(!Up(500))return \"held\";",
    "return Send(new[]{K(17,false),K(86,false),K(86,true),K(17,true)})==4?\"sent\":\"blocked\";}}"
].join("");

/** What `openLauncherOver` needs of the open shell (`WindowsLister`). */
export interface ForegroundLook {
    front(): Promise<bigint>;
    maskAlt(): Promise<void>;
}

/** Longest the launcher waits for the look at what is in front before it shows anyway. */
export const LOOK_BEFORE_SHOW_MS = 150;

/**
 * Open the launcher from its key (Windows): ask which window is in front, and
 * mask a held Alt, then `show` - once the look has answered, or after
 * `LOOK_BEFORE_SHOW_MS` at most. Asked after the show, the look would race the
 * launcher's own activation and name the launcher; asked before, it names the
 * window the person was typing in. Answers that window, or what a late look
 * saw (which `Paste` ignores when it is the launcher), or 0.
 */
export async function openLauncherOver(look: ForegroundLook, show: () => void, waitMs = LOOK_BEFORE_SHOW_MS): Promise<bigint> {
    const front = look.front().catch(() => 0n);
    void look.maskAlt().catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const seen = await Promise.race([front, new Promise<null>((done) => (timer = setTimeout(() => done(null), waitMs)))]);
    clearTimeout(timer);
    show();
    return seen ?? (await front);
}

/** A shell command that compiles the paste call when this shell has not yet, then runs `call`. */
export function pasteCommand(call: string, end: string): string {
    return `if (-not ('${PASTE_TYPE}' -as [type])) { try { Add-Type -TypeDefinition '${PASTE_SOURCE}' -ErrorAction Stop } catch { } }; if ('${PASTE_TYPE}' -as [type]) { ${call} } else { 'unavailable' }; '${end}'\n`;
}

/** A window handle as the shell takes it: a non-negative integer, or 0. */
export function handleArg(handle: number | bigint | null | undefined): string {
    if (typeof handle === "bigint") return handle >= 0n ? handle.toString() : "0";
    return typeof handle === "number" && Number.isSafeInteger(handle) && handle >= 0 ? String(handle) : "0";
}

/** A native window handle buffer (`getNativeWindowHandle`) as a number. */
export function handleOf(buffer: Buffer | null | undefined): bigint {
    if (!buffer) return 0n;
    if (buffer.length >= 8) return buffer.readBigUInt64LE(0);
    if (buffer.length >= 4) return BigInt(buffer.readUInt32LE(0));
    return 0n;
}

function run(file: string, args: readonly string[]): Promise<boolean> {
    return new Promise((done) => {
        execFile(file, [...args], { windowsHide: true, timeout: 5_000 }, (failed) => done(!failed));
    });
}

/** Press the system's paste keys in the program in front (macOS, Linux; Windows goes through `WindowsLister.paste`). */
export function pressPaste(platform: NodeJS.Platform = process.platform): Promise<boolean> {
    if (platform === "darwin") return run("osascript", ["-e", 'tell application "System Events" to keystroke "v" using command down']);
    if (platform === "linux") return run("xdotool", ["key", "--clearmodifiers", "ctrl+v"]);
    return Promise.resolve(false);
}
