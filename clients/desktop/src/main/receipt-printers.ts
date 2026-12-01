/**
 * Receipt printers for Polaris Hospitality on this computer.
 *
 * Two things a browser cannot do and a till needs:
 *
 * - Print to a printer installed on the computer without a dialog. The ticket
 *   goes either raw (the ESC/POS or Star bytes the server encoded, straight to
 *   the print queue the way QZ Tray does it: `lp -o raw` on macOS and Linux,
 *   the spooler's RAW datatype through `WritePrinter` on Windows, as Microsoft's
 *   KB 322091 sample), or as a page for the printer's own driver
 *   (`webContents.print` with `silent`), for a printer that takes graphics only.
 *   On Windows this is what reaches a USB printer whose own driver holds it,
 *   which WebUSB cannot open.
 * - Pick a USB device, serial port or Bluetooth printer for WebUSB, Web Serial
 *   and Web Bluetooth: Chromium's chooser is the browser's, and in Electron the
 *   app draws it (Electron, "Device Access"). Here it is the system's own
 *   message box listing what is plugged in.
 *
 * Only the configured Polaris asks; every argument is validated again here.
 * Processes are started with an argument array and no shell, and the printer
 * name travels as an argument, never inside a command line.
 */

import { z } from "zod";

export const PRINTER_NAME = z.string().trim().min(1).max(200);
/** A ticket is a few KB; a logo raster a few hundred. 2 MB is far past any ticket. */
export const RAW_MAX_BYTES = 2 * 1024 * 1024;
export const rawInput = z.object({ printer: PRINTER_NAME, data: z.string().max(Math.ceil((RAW_MAX_BYTES * 4) / 3) + 4) });
export const pageInput = z.object({ printer: PRINTER_NAME, html: z.string().min(1).max(2_000_000) });

export type PrintAnswer = { ok: true; } | { ok: false; error: "invalid" | "not-found" | "failed"; };

/** The base64 a page sent, as bytes; null when it is not base64 or too long. */
export function decodeRaw(data: string): Buffer | null {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
    const bytes = Buffer.from(data, "base64");
    return bytes.length > 0 && bytes.length <= RAW_MAX_BYTES ? bytes : null;
}

/**
 * The Windows script that hands a file to the spooler as RAW, so the driver
 * passes the bytes through untouched (KB 322091). The printer and the file
 * are parameters, read from the argument list, never pasted into the source.
 */
export const WINDOWS_RAW_SCRIPT = `param([Parameter(Mandatory=$true)][string]$Printer, [Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PolarisRawPrint {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
    [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr handle);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern int StartDocPrinter(IntPtr handle, int level, [In] DOCINFO info);
    [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr handle, byte[] bytes, int count, out int written);
    public static int Send(string printer, byte[] bytes) {
        IntPtr handle;
        if (!OpenPrinter(printer, out handle, IntPtr.Zero)) return 2;
        try {
            DOCINFO info = new DOCINFO(); info.pDocName = "Polaris ticket"; info.pDataType = "RAW";
            if (StartDocPrinter(handle, 1, info) == 0) return 3;
            try {
                if (!StartPagePrinter(handle)) return 3;
                int written; bool ok = WritePrinter(handle, bytes, bytes.Length, out written);
                EndPagePrinter(handle);
                return ok && written == bytes.Length ? 0 : 4;
            } finally { EndDocPrinter(handle); }
        } finally { ClosePrinter(handle); }
    }
}
"@
exit [PolarisRawPrint]::Send($Printer, [System.IO.File]::ReadAllBytes($Path))
`;

/** The process that sends a raw file to a print queue on this platform. */
export function rawCommand(platform: NodeJS.Platform, printer: string, file: string, script: string): { command: string; args: string[]; } {
    if (platform === "win32") {
        return { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Printer", printer, "-Path", file] };
    }
    // CUPS on macOS and Linux: `-o raw` skips the filters, as QZ Tray's forceRaw does.
    return { command: "lp", args: ["-d", printer, "-o", "raw", "--", file] };
}

/** What a failed send means to the page: on Windows exit 2 is "no such printer". */
export function rawFailure(platform: NodeJS.Platform, code: number | null, stderr: string): "not-found" | "failed" {
    if (platform === "win32") return code === 2 ? "not-found" : "failed";
    return /does not exist|unknown printer|not exist/i.test(stderr) ? "not-found" : "failed";
}

/** A device the chooser can list, whatever kind it is. */
export interface ChoiceDevice {
    readonly id: string;
    readonly label: string;
}

/** Names for the chooser's buttons: the device's own name, or its ids when it has none. */
export function usbChoices(list: readonly { deviceId: string; productName?: string; manufacturerName?: string; vendorId: number; productId: number; }[]): ChoiceDevice[] {
    const hex = (value: number) => value.toString(16).padStart(4, "0");
    return list.map((device) => ({
        id: device.deviceId,
        label: [device.manufacturerName, device.productName].filter(Boolean).join(" ").trim() || `USB ${hex(device.vendorId)}:${hex(device.productId)}`
    }));
}

export function serialChoices(list: readonly { portId: string; portName?: string; displayName?: string; }[]): ChoiceDevice[] {
    return list.map((port) => ({ id: port.portId, label: [port.displayName, port.portName].filter(Boolean).join(" - ") || port.portId }));
}

export function bluetoothChoices(list: readonly { deviceId: string; deviceName?: string; }[]): ChoiceDevice[] {
    // A device that has not said its name yet is still offered, by its id.
    return list.map((device) => ({ id: device.deviceId, label: device.deviceName?.trim() || device.deviceId }));
}

/** The chooser's answer: the device on the button pressed, or "" (cancel, which the page reads as nothing picked). */
export function chosen(choices: readonly ChoiceDevice[], button: number): string {
    return button >= 0 && button < choices.length ? choices[button]!.id : "";
}
