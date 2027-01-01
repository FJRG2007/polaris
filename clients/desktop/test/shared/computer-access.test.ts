import { describe, expect, it } from "vitest";
import { decideApp, pointAllowed, standingOf, visibleParts, type AppAnswers, type AppIdentity, type ScreenWindow } from "@/shared/computer-access";

const NOTHING: AppAnswers = { kept: new Map(), task: new Set() };
const sheet: AppIdentity = { id: "C:\\Program Files\\Sheets\\Sheets.exe", name: "Sheets" };
const sheetKey = sheet.id.toLowerCase();

describe("which apps may be used", () => {
    it("asks the first time, and remembers the answer whatever the casing", () => {
        expect(decideApp(sheet, "win32", NOTHING)).toEqual({ kind: "ask", canAlways: true });
        const kept = { ...NOTHING, kept: new Map([[sheetKey, "always" as const]]) };
        expect(decideApp({ ...sheet, id: "c:/program files/sheets/SHEETS.EXE" }, "win32", kept)).toEqual({ kind: "allow" });
        expect(decideApp(sheet, "win32", { ...NOTHING, task: new Set([sheetKey]) })).toEqual({ kind: "allow" });
    });

    it("never opens what holds secrets, the system's own prompts or Polaris, even when allowed", () => {
        for (const id of ["C:\\Apps\\1Password.exe", "C:\\Windows\\System32\\consent.exe", "D:\\Polaris\\Polaris.exe"]) {
            const all = { kept: new Map([[id.toLowerCase(), "always" as const]]), task: new Set([id.toLowerCase()]) };
            expect(decideApp({ id, name: "Notes" }, "win32", all)).toEqual({ kind: "refuse", reason: "protected" });
        }
        expect(standingOf({ id: "com.1password.1password", name: "x" }, "darwin")).toBe("never");
        expect(standingOf({ id: "com.apple.Passwords", name: "x" }, "darwin")).toBe("never");
        expect(standingOf({ id: "/usr/bin/keepassxc", name: "x" }, "linux")).toBe("never");
        expect(standingOf({ id: "C:\\dev\\electron.exe", name: "x" }, "win32", ["c:\\dev\\electron.exe"])).toBe("never");
    });

    it("asks about a terminal every time", () => {
        const id = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
        const kept = { ...NOTHING, kept: new Map([[id.toLowerCase(), "always" as const]]) };
        expect(decideApp({ id, name: "PowerShell" }, "win32", kept)).toEqual({ kind: "ask", canAlways: false });
    });

    it("refuses an app the person refused, or one the system cannot name", () => {
        const denied = { kept: new Map([[sheetKey, "deny" as const]]), task: new Set([sheetKey]) };
        expect(decideApp(sheet, "win32", denied)).toEqual({ kind: "refuse", reason: "denied" });
        expect(decideApp({ id: " ", name: "Sheets" }, "win32", NOTHING)).toEqual({ kind: "refuse", reason: "unknown" });
    });
});

describe("what a screenshot shows", () => {
    const screen = { x: 0, y: 0, width: 100, height: 100 };
    const bank: AppIdentity = { id: "C:\\bank.exe", name: "Sheets" };
    const allowed = (app: AppIdentity) => app.id === sheet.id;
    const at = (app: AppIdentity, x: number, y: number, width: number, height: number): ScreenWindow => ({ app, bounds: { x, y, width, height } });
    const shownAt = (windows: ScreenWindow[], x: number, y: number) =>
        visibleParts(windows, allowed, screen).some((part) => x >= part.x && y >= part.y && x < part.x + part.width && y < part.y + part.height);

    it("matches the window in front at every point, however they overlap", () => {
        const windows = [at(bank, 30, 30, 20, 20), at(sheet, 20, 20, 60, 60), at(bank, 0, 0, 90, 50), at(sheet, -10, 40, 200, 30)];
        for (let x = 0; x < 100; x++)
            for (let y = 0; y < 100; y++) expect(shownAt(windows, x, y), `${x},${y}`).toBe(pointAllowed(windows, allowed, x, y));
    });

    it("shows nothing of the desktop, of other apps or outside the screen", () => {
        expect(visibleParts([at(bank, 0, 0, 100, 100), at(sheet, 0, 0, 100, 100)], allowed, screen)).toEqual([]);
        expect(visibleParts([], allowed, screen)).toEqual([]);
        expect(visibleParts([at(sheet, 90, 90, 50, 50)], allowed, screen)).toEqual([{ x: 90, y: 90, width: 10, height: 10 }]);
    });
});
