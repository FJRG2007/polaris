/**
 * The Windows helper that types: a small `SendInput` caller PowerShell compiles
 * as it starts. Used by control of this computer from a call and by Polar.
 *
 * No `electron` import: the process is handed in.
 */

import { createInterface } from "node:readline";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { HeldInput, helperLine, type ControlInput, type PixelRect } from "@/shared/remote-control";

/** Carried by the input Polar sends, so its helper can tell it from the person's. */
export const OWN_INPUT_MARK = 0x504c5253;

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
    "static void Mouse(int dx,int dy,uint data,uint flags){IN i=new IN();i.type=0;i.mi.dx=dx;i.mi.dy=dy;i.mi.data=data;i.mi.flags=flags;i.mi.extra=M;Send(i);}",
    "static IntPtr M=IntPtr.Zero;public static void Run(){Run(0);}",
    "public static void Run(int mark){M=new IntPtr(mark);try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}Console.Out.WriteLine(\"ready\");Console.Out.Flush();string line;",
    "while((line=Console.In.ReadLine())!=null){string[] p=line.Trim().Split((char)32);try{",
    "if(p[0]==\"m\"&&p.Length==3){int vx=GetSystemMetrics(76),vy=GetSystemMetrics(77),vw=GetSystemMetrics(78),vh=GetSystemMetrics(79);",
    "long x=long.Parse(p[1]),y=long.Parse(p[2]);if(vw<2||vh<2)continue;",
    "Mouse((int)((x-vx)*65535/(vw-1)),(int)((y-vy)*65535/(vh-1)),0,0x0001|0x8000|0x4000);}",
    "else if(p[0]==\"b\"&&p.Length==3){int b=int.Parse(p[1]);bool d=p[2]==\"d\";",
    "uint f=b==0?(d?0x0002u:0x0004u):b==1?(d?0x0020u:0x0040u):(d?0x0008u:0x0010u);Mouse(0,0,0,f);}",
    "else if(p[0]==\"w\"&&p.Length==3){int v=int.Parse(p[1]),h=int.Parse(p[2]);if(v!=0)Mouse(0,0,(uint)v,0x0800);if(h!=0)Mouse(0,0,(uint)h,0x1000);}",
    "else if(p[0]==\"u\"&&p.Length==2){IN i=new IN();i.type=1;i.ki.extra=M;i.ki.scan=(ushort)int.Parse(p[1]);i.ki.flags=0x0004;Send(i);i.ki.flags=0x0006;Send(i);}",
    "else if(p[0]==\"k\"&&p.Length==4){IN i=new IN();i.type=1;i.ki.extra=M;i.ki.scan=(ushort)int.Parse(p[1]);",
    "i.ki.flags=0x0008|(p[2]==\"1\"?0x0001u:0u)|(p[3]==\"u\"?0x0002u:0u);Send(i);}",
    "}catch(Exception){}Console.Out.Flush();}}}"
].join("");

export function inputHelperScript(mark = 0): string {
    return `Add-Type -TypeDefinition '${INPUT_HELPER_SOURCE}'; [${HELPER_TYPE}]::Run(${mark || ""})`;
}

/** The helper process and what it holds down, for whoever is allowed to type. */
export interface InputDriver {
    apply(events: readonly ControlInput[], screen: PixelRect): void;
    /** Type characters as they are, whatever the keyboard layout. */
    text(value: string): void;
    /** Let go of every key and button still held. */
    release(screen: PixelRect): void;
    close(screen: PixelRect): void;
}

/** Type through a running helper; `lost` is called when it fails or dies. */
export function inputDriver(helper: ChildProcessWithoutNullStreams, lost: () => void): InputDriver {
    let closed = false;
    const fail = () => {
        if (!closed) lost();
    };
    const lines = createInterface({ input: helper.stdout });
    lines.on("line", (line) => {
        if (line.trim() === "failed") fail();
    });
    helper.stdin.on("error", () => undefined);
    helper.once("exit", fail);
    helper.once("error", fail);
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
            helper.stdin.end();
            setTimeout(() => {
                if (helper.exitCode === null) helper.kill();
            }, 2_000).unref?.();
        }
    };
}
