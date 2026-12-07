/**
 * Follows one window of another program on Windows - where it is, whether it
 * is minimized, whether it still exists - so the drawing overlay can sit
 * exactly over a shared window while it moves and resizes.
 *
 * Electron can place its own windows but cannot read anybody else's, so this
 * starts one PowerShell that compiles a small reader (the same way
 * `game-detect` reads the window in front) and prints a line only when what it
 * reads changes, twenty times a second at most: `s <left> <top> <right>
 * <bottom>` in physical pixels, `h` while there is nothing to draw over, `g`
 * once the window is closed (see `parseTrackLine`). The reader is made
 * per-monitor DPI aware so every number is a physical pixel, and it stops on
 * its own when this app's process is gone, so a crash leaves nothing behind.
 */

import { createInterface } from "node:readline";
import { parseTrackLine, type WindowState } from "@/shared/share-target";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

const TRACK_TYPE = "PolarisWindowTrack";

/** DWMWA_EXTENDED_FRAME_BOUNDS (9) is the visible frame, without the
 *  invisible resize border and shadow; DWMWA_CLOAKED (14) is a window on
 *  another virtual desktop, or one a store app has hidden. */
export const TRACK_SOURCE = [
    "using System;using System.Threading;using System.Diagnostics;using System.Runtime.InteropServices;",
    `public static class ${TRACK_TYPE}{`,
    "[DllImport(\"user32.dll\")]static extern bool IsWindow(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern bool IsWindowVisible(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern bool IsIconic(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern bool SetProcessDpiAwarenessContext(IntPtr v);",
    "[DllImport(\"dwmapi.dll\")]static extern int DwmGetWindowAttribute(IntPtr w,int a,out Box b,int size);",
    "[DllImport(\"dwmapi.dll\")]static extern int DwmGetWindowAttribute(IntPtr w,int a,out int v,int size);",
    "[StructLayout(LayoutKind.Sequential)]public struct Box{public int Left,Top,Right,Bottom;}",
    "public static void Run(long handle,int parent){try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}",
    "var w=new IntPtr(handle);string last=null;int n=0;while(true){string line;",
    "if(!IsWindow(w))line=\"g\";else{int cloaked=0;DwmGetWindowAttribute(w,14,out cloaked,4);Box b;",
    "if(!IsWindowVisible(w)||IsIconic(w)||cloaked!=0||DwmGetWindowAttribute(w,9,out b,16)!=0)line=\"h\";",
    "else line=\"s \"+b.Left+\" \"+b.Top+\" \"+b.Right+\" \"+b.Bottom;}",
    "if(line!=last){Console.Out.WriteLine(line);Console.Out.Flush();last=line;}if(line==\"g\")return;",
    "if(++n%20==0){try{if(Process.GetProcessById(parent).HasExited)return;}catch{return;}}Thread.Sleep(50);}}}"
].join("");

/** The script for one window: compile the reader, then follow `handle` until
 *  it is closed or `parent` exits. Numbers only go in, checked by the caller. */
export function trackScript(handle: number, parent: number): string {
    return `Add-Type -TypeDefinition '${TRACK_SOURCE}'; [${TRACK_TYPE}]::Run(${handle}, ${parent})`;
}

export type SpawnTracker = (script: string) => ChildProcessWithoutNullStreams;

/** PowerShell with the script as `-EncodedCommand`, so no quote in it is ever
 *  read by a command line. An argument array, no shell. */
export const spawnPowerShell: SpawnTracker = (script) =>
    spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
        windowsHide: true
    });

export interface WindowTracker {
    stop(): void;
}

/**
 * Follow `handle`, handing every change to `onState`. A tracker that dies
 * before the window does reports the window gone: an overlay that can no
 * longer follow is better closed than left where the window used to be.
 */
export function trackWindow(handle: number, onState: (state: WindowState) => void, start: SpawnTracker = spawnPowerShell): WindowTracker {
    if (!Number.isSafeInteger(handle) || handle <= 0) throw new Error("not a window handle");
    let stopped = false;
    let child: ChildProcessWithoutNullStreams;
    try {
        child = start(trackScript(handle, process.pid));
    } catch {
        queueMicrotask(() => onState({ state: "gone" }));
        return { stop: () => undefined };
    }
    child.stdin.end();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
        if (stopped) return;
        const state = parseTrackLine(line);
        if (!state) return;
        if (state.state === "gone") stopped = true;
        onState(state);
    });
    const ended = () => {
        if (stopped) return;
        stopped = true;
        onState({ state: "gone" });
    };
    child.once("exit", ended);
    child.once("error", ended);
    return {
        stop: () => {
            stopped = true;
            lines.close();
            if (child.exitCode === null) child.kill();
        }
    };
}
