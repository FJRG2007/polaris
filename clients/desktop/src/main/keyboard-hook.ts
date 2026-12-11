/**
 * The Windows half of keyboard capture: one PowerShell that compiles a small
 * low-level keyboard hook (WH_KEYBOARD_LL) and installs it only while told to,
 * for one window. While that window is in front, the shortcuts the system
 * would act on itself - the Windows key and anything held with it, Alt+Tab,
 * Alt+Esc, Alt+F4, Alt+Space, Ctrl+Esc, Print Screen - are swallowed and
 * printed as `d|u <vk> <scan> <flags>` for the session to send on. Every other
 * key goes through untouched, so the page still sees it the normal way.
 * Ctrl+Alt+Home unhooks and prints `release`.
 *
 * Ctrl+Alt+Del cannot be taken: it is the secure attention sequence and never
 * reaches a hook. The session's on-screen keyboard sends it instead.
 *
 * Commands go in on stdin (`on <hwnd>`, `off`); stdin closing - this app
 * exiting or crashing - ends the helper and removes the hook with it.
 */

import { createInterface } from "node:readline";
import { spawnPowerShell, type SpawnTracker } from "@/main/window-track";
import { parseHookLine, type CapturedKey } from "@/shared/keyboard-capture";

const HOOK_TYPE = "PolarisKeyHook";

/** C# 5, no single quote anywhere: it goes inside a single-quoted PowerShell string. */
export const HOOK_SOURCE = [
    "using System;using System.Threading;using System.Runtime.InteropServices;",
    `public static class ${HOOK_TYPE}{`,
    "delegate IntPtr Proc(int code,IntPtr wParam,IntPtr lParam);",
    "[StructLayout(LayoutKind.Sequential)]struct Key{public uint vk,scan,flags,time;public IntPtr extra;}",
    "[StructLayout(LayoutKind.Sequential)]struct Msg{public IntPtr hwnd;public uint message;public IntPtr wParam,lParam;public uint time;public int x,y;}",
    "[DllImport(\"user32.dll\")]static extern IntPtr SetWindowsHookEx(int id,Proc fn,IntPtr mod,uint thread);",
    "[DllImport(\"user32.dll\")]static extern bool UnhookWindowsHookEx(IntPtr h);",
    "[DllImport(\"user32.dll\")]static extern IntPtr CallNextHookEx(IntPtr h,int code,IntPtr wParam,IntPtr lParam);",
    "[DllImport(\"user32.dll\")]static extern IntPtr GetForegroundWindow();",
    "[DllImport(\"user32.dll\")]static extern int GetMessage(out Msg m,IntPtr w,uint min,uint max);",
    "[DllImport(\"user32.dll\")]static extern bool PeekMessage(out Msg m,IntPtr w,uint min,uint max,uint remove);",
    "[DllImport(\"user32.dll\")]static extern bool PostThreadMessage(uint thread,uint msg,IntPtr wParam,IntPtr lParam);",
    "[DllImport(\"kernel32.dll\")]static extern uint GetCurrentThreadId();",
    "[DllImport(\"kernel32.dll\")]static extern IntPtr GetModuleHandle(string name);",
    "static Proc proc=Hook;static IntPtr hook=IntPtr.Zero;static long target=0;static bool ctrl,win;static bool[] held=new bool[256];static uint thread;",
    "static void Say(string s){Console.Out.WriteLine(s);Console.Out.Flush();}",
    "static IntPtr Hook(int code,IntPtr wParam,IntPtr lParam){if(code>=0){",
    "int m=wParam.ToInt32();bool down=m==0x100||m==0x104;bool up=m==0x101||m==0x105;",
    "Key k=(Key)Marshal.PtrToStructure(lParam,typeof(Key));uint vk=k.vk&0xFF;",
    "if(vk==0xA2||vk==0xA3||vk==0x11){if(down)ctrl=true;if(up)ctrl=false;}",
    "if(vk==0x5B||vk==0x5C){if(down)win=true;if(up)win=false;}",
    "long t=Interlocked.Read(ref target);",
    "if(t!=0&&GetForegroundWindow().ToInt64()==t&&(k.flags&0x10)==0){bool alt=(k.flags&0x20)!=0;bool take=false;",
    "if(down&&ctrl&&alt&&vk==0x24){Interlocked.Exchange(ref target,0);PostThreadMessage(thread,0x8002,IntPtr.Zero,IntPtr.Zero);Say(\"release\");return (IntPtr)1;}",
    "if(down){take=vk==0x5B||vk==0x5C||win||vk==0x2C||(alt&&(vk==0x09||vk==0x1B||vk==0x73||vk==0x20))||(ctrl&&vk==0x1B);if(take)held[vk]=true;}",
    "else if(up){take=held[vk]||vk==0x5B||vk==0x5C||vk==0x2C;held[vk]=false;}",
    "if(take){Say((down?\"d \":\"u \")+vk+\" \"+k.scan+\" \"+k.flags);return (IntPtr)1;}}}",
    "return CallNextHookEx(hook,code,wParam,lParam);}",
    "static void Read(){string line;while((line=Console.In.ReadLine())!=null){line=line.Trim();long h;",
    "if(line.StartsWith(\"on \")&&long.TryParse(line.Substring(3),out h)&&h>0){Interlocked.Exchange(ref target,h);PostThreadMessage(thread,0x8001,IntPtr.Zero,IntPtr.Zero);}",
    "else if(line==\"off\"){Interlocked.Exchange(ref target,0);PostThreadMessage(thread,0x8002,IntPtr.Zero,IntPtr.Zero);}}",
    "PostThreadMessage(thread,0x12,IntPtr.Zero,IntPtr.Zero);}",
    "public static void Run(){thread=GetCurrentThreadId();Msg m;PeekMessage(out m,IntPtr.Zero,0,0,0);",
    "var reader=new Thread(Read);reader.IsBackground=true;reader.Start();Say(\"ready\");",
    "while(GetMessage(out m,IntPtr.Zero,0,0)>0){",
    "if(m.message==0x8001&&hook==IntPtr.Zero){ctrl=false;win=false;held=new bool[256];hook=SetWindowsHookEx(13,proc,GetModuleHandle(null),0);if(hook==IntPtr.Zero)Say(\"failed\");}",
    "else if(m.message==0x8002&&hook!=IntPtr.Zero){UnhookWindowsHookEx(hook);hook=IntPtr.Zero;}}",
    "if(hook!=IntPtr.Zero)UnhookWindowsHookEx(hook);}}"
].join("");

export function hookScript(): string {
    return `Add-Type -TypeDefinition '${HOOK_SOURCE}'; [${HOOK_TYPE}]::Run()`;
}

export interface KeyboardHookHandlers {
    onKey(key: CapturedKey): void;
    /** Ctrl+Alt+Home: the helper has already unhooked itself. */
    onRelease(): void;
    /** The helper is gone - it crashed, could not compile, or was stopped. */
    onExit(): void;
    /** The system refused the hook. */
    onFailed?(): void;
}

export interface KeyboardHook {
    /** Hook while `hwnd` (decimal) is the window in front. */
    on(hwnd: string): void;
    off(): void;
    stop(): void;
}

const HANDLE = /^[1-9]\d{0,19}$/;

export function startKeyboardHook(handlers: KeyboardHookHandlers, start: SpawnTracker = spawnPowerShell): KeyboardHook {
    let stopped = false;
    const child = start(hookScript());
    const send = (line: string) => {
        if (stopped || !child.stdin.writable) return;
        child.stdin.write(`${line}\n`);
    };
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (raw) => {
        if (stopped) return;
        const line = parseHookLine(raw);
        if (!line) return;
        if (line.kind === "key") handlers.onKey(line.key);
        else if (line.kind === "release") handlers.onRelease();
        else if (line.kind === "failed") handlers.onFailed?.();
    });
    const ended = () => {
        if (stopped) return;
        stopped = true;
        handlers.onExit();
    };
    child.once("exit", ended);
    child.once("error", ended);
    child.stdin.on("error", () => undefined);
    return {
        on: (hwnd) => {
            if (!HANDLE.test(hwnd)) throw new Error("not a window handle");
            send(`on ${hwnd}`);
        },
        off: () => send("off"),
        stop: () => {
            if (stopped) return;
            stopped = true;
            lines.close();
            child.stdin.end();
            if (child.exitCode === null) child.kill();
        }
    };
}
