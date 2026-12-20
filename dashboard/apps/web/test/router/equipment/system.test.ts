/**
 * The System menu of a RouterOS router: what its replies say, what the screen may
 * send back, and the one account Polaris never lets go of. Replies are shaped as
 * the REST API prints them (every value a string); no hardware is involved.
 */

import { describe, expect, it } from "vitest";
import * as system from "@/lib/router/equipment/system";

const ROUTER_ID = "0b0e7c1e-5b5e-4d0a-9d3c-2f4e1a6b7c8d";

describe("health", () => {
    const resource = {
        "board-name": "RB5009UG+S+",
        version: "7.16.1 (stable)",
        uptime: "1d7h44m20s",
        "cpu-load": "7",
        "cpu-count": "4",
        "free-memory": "3221225472",
        "total-memory": "4294967296",
        "free-hdd-space": "100",
        "total-hdd-space": "400",
        "architecture-name": "arm64"
    };

    it("reads the figures and derives used memory and disk", () => {
        const health = system.readHealth(resource, [], {
            model: "RB5009UG+S+",
            "serial-number": "A1B2"
        });
        expect(health).toMatchObject({
            board: "RB5009UG+S+",
            cpuLoad: 7,
            memoryUsed: 1073741824,
            diskUsed: 300,
            serial: "A1B2",
            temperature: null,
            voltage: null
        });
    });

    it("reads sensors from a list of named values", () => {
        const health = system.readHealth(
            resource,
            [
                { ".id": "*0", name: "voltage", value: "24.1", type: "V" },
                { ".id": "*1", name: "temperature", value: "41", type: "C" }
            ],
            {}
        );
        expect(health.voltage).toBe(24.1);
        expect(health.temperature).toBe(41);
    });

    it("reads sensors from one record, and tolerates none", () => {
        expect(system.healthValues([{ temperature: "38", voltage: "12.0" }])).toEqual({
            temperature: 38,
            voltage: 12
        });
        expect(system.readHealth({}, [], {})).toMatchObject({ cpuLoad: null, memoryUsed: null });
    });
});

describe("identity and clock", () => {
    it("trims and refuses a name the router would not take", () => {
        expect(
            system.identitySchema.parse({ routerId: ROUTER_ID, name: " Office-Router " }).name
        ).toBe("Office-Router");
        for (const name of ["", "-x", "a/b", "x".repeat(64)])
            expect(system.identitySchema.safeParse({ routerId: ROUTER_ID, name }).success).toBe(
                false
            );
    });

    it("reads the servers from RouterOS' comma string", () => {
        expect(system.serversOf("pool.ntp.org, 10.0.0.2,")).toEqual(["pool.ntp.org", "10.0.0.2"]);
        expect(
            system.readClock(
                { "time-zone-name": "Europe/Madrid", date: "2026-12-18", time: "10:00:00" },
                { enabled: "yes", servers: "pool.ntp.org" }
            )
        ).toMatchObject({ timeZone: "Europe/Madrid", ntpEnabled: true, servers: ["pool.ntp.org"] });
    });

    it("validates the time zone and the servers", () => {
        const base = { routerId: ROUTER_ID, ntpEnabled: true };
        expect(
            system.clockSchema.safeParse({
                ...base,
                timeZone: "Europe/Madrid",
                servers: ["10.0.0.2"]
            }).success
        ).toBe(true);
        expect(
            system.clockSchema.safeParse({ ...base, timeZone: "a b", servers: [] }).success
        ).toBe(false);
        expect(
            system.clockSchema.safeParse({ ...base, timeZone: "UTC", servers: ["x/y"] }).success
        ).toBe(false);
        expect(
            system.clockSchema.safeParse({
                ...base,
                timeZone: "UTC",
                servers: ["a", "b", "c", "d", "e"]
            }).success
        ).toBe(false);
    });
});

describe("users", () => {
    const records = [
        {
            ".id": "*1",
            name: "admin",
            group: "full",
            disabled: "false",
            "last-logged-in": "dec/18/2026 09:00:00"
        },
        { ".id": "*2", name: "admin2", group: "read", disabled: "true", password: "never-sent" }
    ];

    it("marks the account Polaris uses and never carries a password", () => {
        const users = system.readUsers(records, "admin");
        expect(users.map((one) => one.self)).toEqual([true, false]);
        expect(users[1]).toMatchObject({ name: "admin2", group: "read", disabled: true });
        expect(JSON.stringify(users)).not.toContain("never-sent");
    });

    it("refuses to touch the account Polaris signs in with", () => {
        const users = system.readUsers(records, "admin");
        expect(system.userChange(users, "*1")).toEqual({ ok: false, refusal: "self" });
        expect(system.userChange(users, "*9")).toEqual({ ok: false, refusal: "missing" });
        expect(system.userChange(users, "*2")).toMatchObject({ ok: true });
    });

    it("reads groups and their policies", () => {
        expect(system.readGroups([{ name: "read", policy: "local,telnet,ssh,read" }])).toEqual([
            { name: "read", policy: ["local", "telnet", "ssh", "read"] }
        ]);
    });

    it("validates a new user and refuses a password that echoes the name", () => {
        const good = {
            routerId: ROUTER_ID,
            name: "admin2",
            password: "t0ugh-Passphrase",
            group: "read"
        };
        expect(system.addUserSchema.safeParse(good).success).toBe(true);
        expect(system.addUserSchema.safeParse({ ...good, password: "short" }).success).toBe(false);
        expect(system.addUserSchema.safeParse({ ...good, name: "bad name" }).success).toBe(false);
        const echo = system.addUserSchema.safeParse({ ...good, password: "My-Admin2-pass" });
        expect(echo.success).toBe(false);
        expect(echo.error?.issues[0]?.message).toBe("passwordIsName");
        expect(system.passwordEchoesName("A.D.M.I.N.2!", "admin2")).toBe(true);
    });
});

describe("updates", () => {
    it("compares dotted versions by their numbers", () => {
        expect(system.versionNewer("7.16.2", "7.16.1")).toBe(true);
        expect(system.versionNewer("7.16.1", "7.16.1")).toBe(false);
        expect(system.versionNewer("7.9", "7.16")).toBe(false);
        expect(system.versionNewer("7.17", "7.16.2")).toBe(true);
        expect(system.versionNewer("", "7.16")).toBe(false);
    });

    it("says what is available for the system and the firmware", () => {
        const update = system.readUpdate(
            {
                channel: "stable",
                "installed-version": "7.16.1",
                "latest-version": "7.16.2",
                status: "New version is available"
            },
            { routerboard: "true", "current-firmware": "7.15", "upgrade-firmware": "7.16.2" }
        );
        expect(update).toMatchObject({
            channel: "stable",
            available: true,
            firmware: { available: true, supported: true }
        });
        const same = system.readUpdate(
            { "installed-version": "7.16.2", "latest-version": "7.16.2" },
            {}
        );
        expect(same.available).toBe(false);
        expect(same.firmware.supported).toBe(false);
    });
});

describe("backups", () => {
    it("names a backup by its UTC time", () => {
        const stem = system.backupStem(new Date("2026-12-18T09:05:03.250Z"));
        expect(stem).toBe("polaris-backup-20261218-090503");
        expect(system.backupFileName(stem, "export")).toBe("polaris-backup-20261218-090503.rsc");
        expect(system.isBackupName(system.backupFileName(stem, "backup"))).toBe(true);
    });

    it("lists only Polaris' own files, newest first", () => {
        const files = system.backupHistory([
            {
                name: "polaris-backup-20261217-010000.backup",
                size: "1200",
                "creation-time": "dec/17/2026 01:00:00"
            },
            { name: "polaris-backup-20261218-090503.rsc", size: "800" },
            { name: "mine.backup", size: "5" },
            { name: "polaris-backup-20261218-090503.rsc/../x", size: "5" },
            { name: "flash", type: "directory" }
        ]);
        expect(files.map((one) => [one.name, one.kind, one.size])).toEqual([
            ["polaris-backup-20261218-090503.rsc", "export", 800],
            ["polaris-backup-20261217-010000.backup", "backup", 1200]
        ]);
    });

    it("refuses a file name that is not Polaris'", () => {
        for (const name of ["../x.backup", "mine.backup", "polaris-backup-1.rsc"])
            expect(system.backupFileSchema.safeParse({ routerId: ROUTER_ID, name }).success).toBe(
                false
            );
    });

    it("serves a download only when the router returned the whole text export", () => {
        const name = "polaris-backup-20261218-090503.rsc";
        expect(system.wholeText({ name, size: "5", contents: "hello" })).toBe("hello");
        expect(system.wholeText({ name, size: "9000", contents: "hello" })).toBeNull();
        expect(
            system.wholeText({
                name: "polaris-backup-20261218-090503.backup",
                size: "5",
                contents: "hello"
            })
        ).toBeNull();
    });
});

describe("log", () => {
    const records = [
        { ".id": "*1", time: "09:00:00", topics: "system,info", message: "router rebooted" },
        { ".id": "*2", time: "09:01:00", topics: "dhcp,info", message: "10.0.0.20 assigned" },
        {
            ".id": "*3",
            time: "09:02:00",
            topics: "system,error,critical",
            message: "login failure for user admin2"
        }
    ];

    it("answers newest first with every topic seen", () => {
        const page = system.logPage(records, { topic: null, search: "", limit: 50 });
        expect(page.entries.map((one) => one.id)).toEqual(["*3", "*2", "*1"]);
        expect(page.topics).toEqual(["critical", "dhcp", "error", "info", "system"]);
        expect(page.more).toBe(false);
    });

    it("filters by topic and searches the message without case", () => {
        expect(
            system.logPage(records, { topic: "dhcp", search: "", limit: 50 }).entries
        ).toHaveLength(1);
        expect(
            system.logPage(records, { topic: null, search: "LOGIN", limit: 50 }).entries[0]?.id
        ).toBe("*3");
        expect(
            system.logPage(records, { topic: "dhcp", search: "login", limit: 50 }).entries
        ).toHaveLength(0);
    });

    it("bounds the page and says when more match", () => {
        const page = system.logPage(records, { topic: null, search: "", limit: 2 });
        expect(page.entries).toHaveLength(2);
        expect(page.more).toBe(true);
    });

    it("refuses a page size beyond the cap", () => {
        const base = { routerId: ROUTER_ID };
        expect(system.logQuerySchema.parse(base).limit).toBe(system.LOG_PAGE_DEFAULT);
        expect(
            system.logQuerySchema.safeParse({ ...base, limit: system.LOG_PAGE_MAX + 1 }).success
        ).toBe(false);
        expect(system.logQuerySchema.safeParse({ ...base, topic: "a b" }).success).toBe(false);
    });
});
