/**
 * The Electron side of receipt-printers.ts: the device choosers for WebUSB,
 * Web Serial and Web Bluetooth, and the IPC that prints to an installed
 * printer. Everything that can be decided without Electron lives there, with
 * its tests.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { CHANNELS } from "@/shared/bridge";
import { execFile } from "node:child_process";
import * as printers from "./receipt-printers";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type Session, type WebContents } from "electron";

/** How long Bluetooth scanning runs before the list is shown: printers answer within a few seconds. */
const BLUETOOTH_SCAN_MS = 4000;
const PRINT_TIMEOUT_MS = 30_000;

function originOf(url: string | undefined): string | null {
    try {
        return url ? new URL(url).origin : null;
    } catch {
        return null;
    }
}

async function choose(owner: BrowserWindow | null, title: string, choices: readonly printers.ChoiceDevice[]): Promise<string> {
    if (choices.length === 0) {
        const options = { type: "info" as const, title, message: title, detail: "Nothing is plugged in or switched on. Check the cable or switch the printer on, then try again.", buttons: ["OK"] };
        if (owner) await dialog.showMessageBox(owner, options);
        else await dialog.showMessageBox(options);
        return "";
    }
    const buttons = [...choices.slice(0, 12).map((choice) => choice.label.slice(0, 80)), "Cancel"];
    const options = { type: "question" as const, title, message: title, buttons, cancelId: buttons.length - 1, noLink: true };
    const answer = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    return printers.chosen(choices.slice(0, 12), answer.response);
}

/**
 * Lets the configured Polaris pick a USB device, a serial port or a Bluetooth
 * printer, and keep the permission for it, as Chromium's own chooser would.
 * Any other page is answered with nothing.
 */
export function installDeviceChoosers(session: Session, server: () => string | null): void {
    const ours = (url: string | undefined) => {
        const origin = server();
        return Boolean(origin) && originOf(url) === originOf(origin ?? undefined);
    };
    const windowOf = (contents: WebContents | null | undefined) => (contents ? BrowserWindow.fromWebContents(contents) : null);
    session.on("select-usb-device", (event, details, callback) => {
        event.preventDefault();
        if (!ours(details.frame?.url)) return callback();
        // The frame does not lead back to its window; the one in front is the one that asked.
        void choose(BrowserWindow.getFocusedWindow(), "Choose the printer", printers.usbChoices(details.deviceList))
            .then((id) => callback(id || undefined))
            .catch(() => callback());
    });
    session.on("select-serial-port", (event, portList, contents, callback) => {
        event.preventDefault();
        if (!ours(contents.getURL())) return callback("");
        void choose(windowOf(contents), "Choose the printer's port", printers.serialChoices(portList))
            .then(callback)
            .catch(() => callback(""));
    });
    session.setDevicePermissionHandler((details) => (details.deviceType === "usb" || details.deviceType === "serial") && ours(details.origin));
}

/** Bluetooth's chooser is per window: it fires again and again as the scan finds printers, and answers once. */
export function installBluetoothChooser(contents: WebContents, server: () => string | null): void {
    let pending: { callback: (id: string) => void; list: printers.ChoiceDevice[]; timer: NodeJS.Timeout; } | null = null;
    contents.on("select-bluetooth-device", (event, deviceList, callback) => {
        event.preventDefault();
        const origin = server();
        if (!origin || originOf(contents.getURL()) !== originOf(origin)) return callback("");
        if (pending) {
            pending.list = printers.bluetoothChoices(deviceList);
            pending.callback = callback;
            return;
        }
        const timer = setTimeout(() => {
            const waiting = pending;
            pending = null;
            if (!waiting) return;
            void choose(BrowserWindow.fromWebContents(contents), "Choose the Bluetooth printer", waiting.list)
                .then(waiting.callback)
                .catch(() => waiting.callback(""));
        }, BLUETOOTH_SCAN_MS);
        pending = { callback, list: printers.bluetoothChoices(deviceList), timer };
    });
    contents.on("destroyed", () => {
        if (pending) clearTimeout(pending.timer);
        pending = null;
    });
}

function run(command: string, args: string[]): Promise<{ code: number | null; stderr: string; }> {
    return new Promise((resolve) => {
        execFile(command, args, { timeout: PRINT_TIMEOUT_MS, windowsHide: true, shell: false }, (error, _stdout, stderr) => {
            const code = error ? (typeof (error as { code?: unknown; }).code === "number" ? ((error as { code: number; }).code) : 1) : 0;
            resolve({ code, stderr: String(stderr ?? "") });
        });
    });
}

async function printRaw(printer: string, bytes: Buffer): Promise<printers.PrintAnswer> {
    const dir = await mkdtemp(join(tmpdir(), "polaris-print-"));
    try {
        const file = join(dir, `${randomUUID()}.bin`);
        const script = join(dir, "raw-print.ps1");
        await writeFile(file, bytes);
        if (process.platform === "win32") await writeFile(script, printers.WINDOWS_RAW_SCRIPT, "utf8");
        const { command, args } = printers.rawCommand(process.platform, printer, file, script);
        const result = await run(command, args);
        return result.code === 0 ? { ok: true } : { ok: false, error: printers.rawFailure(process.platform, result.code, result.stderr) };
    } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}

async function printPage(printer: string, html: string): Promise<printers.PrintAnswer> {
    // A window that never shows, with no preload and no Node: it only lays the ticket out for the driver.
    const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
    try {
        await page.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        return await new Promise<printers.PrintAnswer>((resolve) => {
            page.webContents.print({ silent: true, deviceName: printer, printBackground: true, margins: { marginType: "none" } }, (success, reason) =>
                resolve(success ? { ok: true } : { ok: false, error: /invalid printer|not found/i.test(reason) ? "not-found" : "failed" })
            );
        });
    } finally {
        page.destroy();
    }
}

/** The printing channels, answered only for the configured Polaris. */
export function registerReceiptPrinterIpc(fromPolaris: (event: IpcMainInvokeEvent) => boolean): void {
    ipcMain.handle(CHANNELS.receiptPrintersList, async (event) => {
        if (!fromPolaris(event)) return [];
        const list = await event.sender.getPrintersAsync().catch(() => []);
        return list.slice(0, 100).map((printer) => ({ name: printer.name, isDefault: Boolean((printer as { isDefault?: boolean; }).isDefault) }));
    });
    ipcMain.handle(CHANNELS.receiptPrintersRaw, async (event, printer: unknown, data: unknown): Promise<printers.PrintAnswer> => {
        if (!fromPolaris(event)) return { ok: false, error: "invalid" };
        const input = printers.rawInput.safeParse({ printer, data });
        const bytes = input.success ? printers.decodeRaw(input.data.data) : null;
        if (!input.success || !bytes) return { ok: false, error: "invalid" };
        return printRaw(input.data.printer, bytes).catch(() => ({ ok: false, error: "failed" }) as const);
    });
    ipcMain.handle(CHANNELS.receiptPrintersPage, async (event, printer: unknown, html: unknown): Promise<printers.PrintAnswer> => {
        if (!fromPolaris(event)) return { ok: false, error: "invalid" };
        const input = printers.pageInput.safeParse({ printer, html });
        if (!input.success) return { ok: false, error: "invalid" };
        return printPage(input.data.printer, input.data.html).catch(() => ({ ok: false, error: "failed" }) as const);
    });
}
