/**
 * Printing a Hospitality ticket to a printer installed on this computer: the
 * process that sends raw bytes on each platform, the input it accepts, and the
 * names the device chooser offers.
 */

import { describe, expect, it } from "vitest";
import * as printers from "@/main/receipt-printers";

describe("raw printing", () => {
    it("sends through CUPS with filters skipped on macOS and Linux, the name as an argument", () => {
        expect(printers.rawCommand("linux", "XP-80C; rm -rf /", "/tmp/t.bin", "")).toEqual({ command: "lp", args: ["-d", "XP-80C; rm -rf /", "-o", "raw", "--", "/tmp/t.bin"] });
        expect(printers.rawCommand("darwin", "TM-T20", "/tmp/t.bin", "").command).toBe("lp");
    });

    it("sends through the Windows spooler as RAW, printer and file as script parameters", () => {
        const { command, args } = printers.rawCommand("win32", "EPSON TM-T20II Receipt", "C:\t\t.bin", "C:\t\raw-print.ps1");
        expect(command).toBe("powershell.exe");
        expect(args.slice(-4)).toEqual(["-Printer", "EPSON TM-T20II Receipt", "-Path", "C:\t\t.bin"]);
        expect(args).toContain("-File");
        expect(printers.WINDOWS_RAW_SCRIPT).toContain('info.pDataType = "RAW"');
        expect(printers.WINDOWS_RAW_SCRIPT).not.toContain("$Printer\"");
    });

    it("reads a missing printer apart from any other failure", () => {
        expect(printers.rawFailure("win32", 2, "")).toBe("not-found");
        expect(printers.rawFailure("win32", 4, "")).toBe("failed");
        expect(printers.rawFailure("linux", 1, "lp: The printer or class does not exist.")).toBe("not-found");
        expect(printers.rawFailure("darwin", 1, "lp: Error")).toBe("failed");
    });

    it("takes only base64 of a sane size", () => {
        expect([...printers.decodeRaw(Buffer.from([0x1b, 0x40, 0xa4]).toString("base64"))!]).toEqual([0x1b, 0x40, 0xa4]);
        expect(printers.decodeRaw("not base64!")).toBeNull();
        expect(printers.decodeRaw("")).toBeNull();
        expect(printers.rawInput.safeParse({ printer: "", data: "AA==" }).success).toBe(false);
    });
});

describe("device chooser", () => {
    it("names each device by what it says about itself, or by its ids", () => {
        expect(printers.usbChoices([{ deviceId: "1", vendorId: 0x0416, productId: 0x5011, productName: "POS-80", manufacturerName: "Xprinter" }, { deviceId: "2", vendorId: 0x0519, productId: 3 }])).toEqual([
            { id: "1", label: "Xprinter POS-80" },
            { id: "2", label: "USB 0519:0003" }
        ]);
        expect(printers.serialChoices([{ portId: "p", portName: "COM3", displayName: "USB Serial" }])).toEqual([{ id: "p", label: "USB Serial - COM3" }]);
        expect(printers.bluetoothChoices([{ deviceId: "b", deviceName: "" }])).toEqual([{ id: "b", label: "b" }]);
    });

    it("answers the button pressed, and nothing for Cancel", () => {
        const list = [{ id: "a", label: "A" }];
        expect(printers.chosen(list, 0)).toBe("a");
        expect(printers.chosen(list, 1)).toBe("");
    });
});
