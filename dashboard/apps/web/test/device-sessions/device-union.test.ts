/**
 * Which rows of Account > Sessions are one physical device: proof joins rows,
 * likeness never does. Fixture marks and keys are made-up hex, not real ones.
 */

import { describe, expect, it } from "vitest";
import {
    rowProofs,
    summarizeDevice,
    unionDevices,
    wordColumn,
    type DeviceRowFacts
} from "@/lib/device-sessions/device-union";

const AT = new Date("2026-12-10T10:00:00Z");

function row(id: string, extra: Partial<DeviceRowFacts> = {}): DeviceRowFacts {
    return {
        kind: "session",
        id,
        app: "browser",
        os: "Windows",
        browser: "Chrome 140",
        ip: "192.0.2.10",
        lastSeenAt: AT,
        ...extra
    };
}

function groups(rows: DeviceRowFacts[], known = new Map<string, string>()) {
    return unionDevices(rows, known)
        .map((component) => component.rows.map((member) => member.id).sort())
        .sort((a, b) => a[0]!.localeCompare(b[0]!));
}

describe("unionDevices", () => {
    it("joins two sessions of one browser profile by its mark, across hosts and addresses", () => {
        expect(
            groups([
                row("lan", { browserMark: "mark-a", ip: "10.0.0.5" }),
                row("public", { browserMark: "mark-a", ip: "198.51.100.7" })
            ])
        ).toEqual([["lan", "public"]]);
    });

    it("never joins identical-looking devices with no shared proof", () => {
        // Same system, browser, version and address: two laptops behind one router.
        const twins = Array.from({ length: 50 }, (_, index) =>
            row(`twin-${index}`, { browserMark: `mark-${index}` })
        );
        expect(groups(twins)).toHaveLength(50);
        // And rows with no proof at all are each a device of their own.
        const bare = Array.from({ length: 20 }, (_, index) => row(`bare-${index}`));
        expect(groups(bare)).toHaveLength(20);
    });

    it("joins the desktop app, its command line and a paired extension by the device key", () => {
        expect(
            groups([
                row("desktop", {
                    app: "desktop",
                    machineMark: "machine-1",
                    deviceKey: "key-1",
                    browserMark: "mark-d"
                }),
                row("cli", { kind: "cli", app: "cli", deviceKey: "key-1" }),
                row("ext", { kind: "extension", app: "extension", deviceKey: "key-1" }),
                row("chrome", { browserMark: "mark-c" })
            ])
        ).toEqual([["chrome"], ["cli", "desktop", "ext"]]);
    });

    it("joins through a chain of proofs and through the device already on record", () => {
        const known = new Map([
            ["browser:mark-old", "device-1"],
            ["phone:phone-1", "device-1"]
        ]);
        const components = unionDevices(
            [
                row("new-tab", { browserMark: "mark-old" }),
                row("phone", { app: "phone", phoneKey: "phone-1" })
            ],
            known
        );
        expect(components).toHaveLength(1);
        expect(components[0]!.known).toEqual(["device-1"]);
    });

    it("reports two devices on record that one row just proved to be the same, oldest first", () => {
        const known = new Map([
            ["browser:mark-a", "0190-b"],
            ["machine:machine-1", "0190-a"]
        ]);
        const components = unionDevices(
            [row("webview", { browserMark: "mark-a", machineMark: "machine-1" })],
            known
        );
        expect(components[0]!.known).toEqual(["0190-a", "0190-b"]);
    });

    it("never lets a row's own id join it to another row", () => {
        expect(rowProofs(row("solo"))).toEqual([{ kind: "session", value: "solo" }]);
        expect(groups([row("a"), row("b", { kind: "cli", id: "a" })])).toEqual([["a"], ["a"]]);
    });

    it("keeps the false-merge rate at zero over a mixed fixture account", () => {
        // 30 physical devices; each has 1-3 rows sharing one proof, and every
        // device looks the same as every other one.
        const truth = new Map<string, string>();
        const rows: DeviceRowFacts[] = [];
        for (let device = 0; device < 30; device += 1) {
            for (let copy = 0; copy <= device % 3; copy += 1) {
                const id = `d${device}-r${copy}`;
                truth.set(id, `d${device}`);
                rows.push(
                    row(
                        id,
                        device % 2
                            ? { browserMark: `mark-${device}` }
                            : { deviceKey: `key-${device}`, kind: copy ? "cli" : "session" }
                    )
                );
            }
        }
        const components = unionDevices(rows, new Map());
        const falseMerges = components.filter(
            (component) => new Set(component.rows.map((member) => truth.get(member.id))).size > 1
        ).length;
        const splits = new Set(components.map((component) => truth.get(component.rows[0]!.id)))
            .size;
        expect(falseMerges).toBe(0);
        expect(splits).toBe(30);
        expect(components).toHaveLength(30);
    });
});

describe("summarizeDevice", () => {
    it("takes the system version and computer name from native apps only, and every app's version", () => {
        const summary = summarizeDevice([
            row("chrome", { browser: "Chrome 140", os: "Windows", hostname: "spoofed" }),
            row("cli", {
                kind: "cli",
                app: "cli",
                os: "Windows",
                osVersion: "Windows 11 Pro",
                hostname: "WORKSTATION-01",
                appVersion: "2.4.0",
                country: "es",
                lastSeenAt: new Date("2026-12-11T10:00:00Z")
            })
        ]);
        expect(summary).toMatchObject({
            label: "WORKSTATION-01",
            os: "Windows",
            osVersion: "Windows 11 Pro",
            browsers: ["chrome"],
            apps: ["cli", "browser"],
            countries: ["ES"],
            appVersions: [{ app: "cli", version: "2.4.0" }]
        });
    });

    it("names no computer for a browser alone", () => {
        expect(summarizeDevice([row("chrome", { hostname: "claimed" })]).label).toBeNull();
    });
});

describe("wordColumn", () => {
    it("stores whole words between spaces so a cut matches one word only", () => {
        expect(wordColumn(["chrome", "Edge"])).toBe(" chrome edge ");
        expect(wordColumn([])).toBe(" ");
    });
});
