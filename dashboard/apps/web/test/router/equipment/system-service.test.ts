/**
 * The System calls against replayed RouterOS replies: which requests go out, and
 * that the account Polaris signs in with is never removed, moved or re-keyed.
 */

import * as fx from "./fixtures/replay";
import { describe, expect, it, vi } from "vitest";
import { UnreachableError } from "@/lib/router/equipment/transport";

const ROUTER_ID = "0b0e7c1e-5b5e-4d0a-9d3c-2f4e1a6b7c8d";

vi.mock("@/lib/pwned-passwords", () => ({
    passwordIsBreached: async (password: string) => password === "breached-password-1"
}));
vi.mock("@/lib/router/equipment/service", async () => {
    const { RouterOs } = await import("@/lib/router/equipment/routeros");
    return {
        findRouter: async () => ({ username: "admin" }),
        routerOf: (_stored: unknown, transport: never) =>
            new RouterOs({ base: "https://10.0.0.1", username: "admin", password: "x" }, transport)
    };
});

const service = await import("@/lib/router/equipment/system-service");

const USERS = [
    { ".id": "*1", name: "admin", group: "full" },
    { ".id": "*2", name: "admin2", group: "read" }
];
const GROUPS = [{ name: "full" }, { name: "write" }, { name: "read" }];

function users() {
    return [
        fx.on("GET", "/rest/user/group", { body: GROUPS }),
        fx.on("GET", "/rest/user", { body: USERS })
    ];
}

describe("users", () => {
    it("never removes, moves or re-keys the account Polaris uses", async () => {
        const transport = fx.replay(...users());
        for (const run of [
            () => service.removeUser({ routerId: ROUTER_ID, id: "*1" }, transport),
            () => service.setUserGroup({ routerId: ROUTER_ID, id: "*1", group: "read" }, transport),
            () =>
                service.setUserPassword(
                    { routerId: ROUTER_ID, id: "*1", password: "another-long-pass" },
                    transport
                )
        ])
            await expect(run()).rejects.toMatchObject({ code: "self" });
        expect(transport.sent.every((one) => one.method === "GET")).toBe(true);
    });

    it("removes another user", async () => {
        const transport = fx.replay(...users(), fx.on("DELETE", "/rest/user/*2", {}));
        await service.removeUser({ routerId: ROUTER_ID, id: "*2" }, transport);
        expect(transport.sent.at(-1)).toMatchObject({ method: "DELETE" });
    });

    it("adds a user in an existing group, once, with a password that has not leaked", async () => {
        const transport = fx.replay(...users(), fx.on("PUT", "/rest/user", { body: {} }));
        const input = {
            routerId: ROUTER_ID,
            name: "office",
            password: "fresh-passphrase-9",
            group: "read"
        };
        await service.addUser(input, transport);
        expect(JSON.parse(transport.sent.at(-1)!.body!)).toEqual({
            name: "office",
            password: "fresh-passphrase-9",
            group: "read"
        });
        await expect(service.addUser({ ...input, group: "root" }, transport)).rejects.toMatchObject(
            { code: "noGroup" }
        );
        await expect(
            service.addUser({ ...input, name: "admin2" }, transport)
        ).rejects.toMatchObject({ code: "exists" });
        await expect(
            service.addUser({ ...input, password: "breached-password-1" }, transport)
        ).rejects.toMatchObject({ code: "breached" });
    });

    it("does not read a password back", async () => {
        const transport = fx.replay(
            ...users().slice(0, 1),
            fx.on("GET", "/rest/user", {
                body: [{ ".id": "*2", name: "admin2", group: "read", password: "x" }]
            })
        );
        const view = await service.readUsers(ROUTER_ID, transport);
        expect(JSON.stringify(view)).not.toContain('"password"');
    });
});

describe("restarts", () => {
    it("treats the connection dropping after a reboot as sent", async () => {
        const answers = fx.replay(
            fx.on("GET", "/rest/system/identity", { body: { name: "edge" } })
        );
        const dropped = Object.assign(
            async (request: Parameters<typeof answers>[0]) => {
                if (request.method === "GET") return answers(request);
                throw new UnreachableError(new Error("socket closed"));
            },
            { sent: [] }
        );
        await expect(service.reboot(ROUTER_ID, dropped)).resolves.toBeUndefined();
        await expect(service.installUpdate(ROUTER_ID, dropped)).resolves.toBeUndefined();
    });

    it("reports a router that was unreachable before anything was sent", async () => {
        const offline = Object.assign(
            async () => {
                throw new UnreachableError(new Error("connection refused"));
            },
            { sent: [] }
        );
        await expect(service.reboot(ROUTER_ID, offline)).rejects.toBeInstanceOf(UnreachableError);
        await expect(service.installUpdate(ROUTER_ID, offline)).rejects.toBeInstanceOf(
            UnreachableError
        );
    });

    it("still reports a refusal of the reboot", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/system/identity", { body: { name: "edge" } }),
            fx.on("POST", "/rest/system/reboot", { status: 403, body: { detail: "not allowed" } })
        );
        await expect(service.reboot(ROUTER_ID, transport)).rejects.toMatchObject({
            code: "forbidden"
        });
    });
});

describe("backups", () => {
    it("saves a binary backup and an export, then lists them", async () => {
        const transport = fx.replay(
            fx.on("POST", "/rest/system/backup/save", { body: [] }),
            fx.on("POST", "/rest/export", { body: [] }),
            fx.on("GET", "/rest/file", {
                body: [{ ".id": "*A", name: "polaris-backup-20261218-090503.backup", size: "10" }]
            })
        );
        const now = new Date("2026-12-18T09:05:03Z");
        const files = await service.createBackup(
            { routerId: ROUTER_ID, kind: "backup" },
            transport,
            now
        );
        expect(files).toHaveLength(1);
        expect(JSON.parse(transport.sent[0]!.body!)).toMatchObject({
            name: "polaris-backup-20261218-090503"
        });
        await service.createBackup({ routerId: ROUTER_ID, kind: "export" }, transport, now);
        expect(
            JSON.parse(transport.sent.find((one) => one.url.endsWith("/export"))!.body!)
        ).toMatchObject({
            file: "polaris-backup-20261218-090503"
        });
    });

    it("exports without secrets and keeps only the newest of each kind", async () => {
        const stored = Array.from({ length: 7 }, (_, at) => ({
            ".id": `*${at + 1}`,
            name: `polaris-backup-2026121${at}-090503.rsc`,
            size: "10"
        }));
        const transport = fx.replay(
            fx.on("POST", "/rest/export", { body: [] }),
            fx.on("GET", "/rest/file", {
                body: [
                    ...stored,
                    { ".id": "*F", name: "mine.rsc" },
                    { ".id": "*9", name: "polaris-backup-20261201-090503.backup" }
                ]
            }),
            (request) =>
                request.method === "DELETE" && request.url.includes("/rest/file/") ? {} : undefined
        );
        const files = await service.createBackup(
            { routerId: ROUTER_ID, kind: "export" },
            transport
        );
        expect(JSON.parse(transport.sent[0]!.body!)).not.toHaveProperty("show-sensitive");
        const removed = transport.sent
            .filter((one) => one.method === "DELETE")
            .map((one) => one.url.split("/").at(-1));
        expect(removed.sort()).toEqual(["*1", "*2"]);
        expect(files.filter((one) => one.kind === "export")).toHaveLength(5);
        expect(files.some((one) => one.kind === "backup")).toBe(true);
    });

    it("never removes a file Polaris did not make", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/file", { body: [{ ".id": "*B", name: "mine.backup" }] })
        );
        await expect(
            service.removeBackup({ routerId: ROUTER_ID, name: "mine.backup" }, transport)
        ).rejects.toThrow();
        expect(transport.sent.every((one) => one.method === "GET")).toBe(true);
    });
});

describe("log", () => {
    it("asks the router once and bounds what it returns", async () => {
        const body = Array.from({ length: 300 }, (_, at) => ({
            ".id": `*${at}`,
            time: "09:00:00",
            topics: "system,info",
            message: `entry ${at}`
        }));
        const transport = fx.replay(fx.on("GET", "/rest/log", { body }));
        const page = await service.readLog({ routerId: ROUTER_ID, limit: 200 }, transport);
        expect(page.entries).toHaveLength(200);
        expect(page.entries[0]?.message).toBe("entry 299");
        expect(page.more).toBe(true);
        expect(transport.sent).toHaveLength(1);
    });
});
