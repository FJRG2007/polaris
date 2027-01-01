/**
 * A database opened by somebody it was shared with: reading and nothing past it,
 * whatever the owner's login could do.
 */

import { describe, expect, it, vi } from "vitest";
import type { DataAddress, DataDriver, DataEngine, QueryResult } from "@/lib/data/driver";
import {
    borrowed,
    mongoReads,
    mysqlGrantsArePlain,
    redisReads,
    SHARED_COMMAND_REFUSED,
    SHARED_LOGIN_TOO_STRONG
} from "@/lib/data/borrowed";

const TLS = { mode: "disable" } as unknown as DataAddress["tls"];

function address(engine: DataEngine, database: string | null = "shop"): DataAddress {
    return { engine, host: "db", port: 1, database, tls: TLS, readOnly: true, borrowed: true };
}

function result(rows: unknown[][]): QueryResult[] {
    return [{ statement: "", columns: ["a"], rows, affected: null, ms: 1 }];
}

function driver(answer: (statement: string) => QueryResult[], over: Partial<DataDriver> = {}) {
    return {
        shape: "sql",
        version: async () => "1",
        namespaces: async () =>
            ["public", "pg_catalog", "information_schema"].map((name) => ({ name, kind: "schema" })),
        relations: vi.fn(async () => []),
        columns: vi.fn(async () => []),
        rows: vi.fn(async () => ({ columns: [], rows: [], total: null })),
        run: vi.fn(async (statement: string) => answer(statement)),
        updateCell: vi.fn(),
        insertRow: vi.fn(),
        deleteRows: vi.fn(),
        createTable: vi.fn(),
        close: vi.fn(),
        ...over
    } as unknown as DataDriver;
}

describe("a shared PostgreSQL or MySQL connection", () => {
    it("has no way to write a row", () => {
        const lent = borrowed(address("postgres"), driver(() => []));
        expect(lent.updateCell).toBeUndefined();
        expect(lent.insertRow).toBeUndefined();
        expect(lent.deleteRows).toBeUndefined();
        expect(lent.createTable).toBeUndefined();
    });

    it("hides the engine's own schemas and refuses them by name", async () => {
        const own = driver(() => []);
        const lent = borrowed(address("postgres"), own);
        expect((await lent.namespaces()).map((entry) => entry.name)).toEqual(["public"]);
        await expect(
            lent.rows("pg_catalog", "pg_authid", { limit: 1, offset: 0 })
        ).rejects.toThrow("There is nothing here by that name.");
        expect(own.rows).not.toHaveBeenCalled();
    });

    it("refuses every statement when the login is an administrator's", async () => {
        const own = driver(() => result([[true]]));
        const lent = borrowed(address("postgres"), own);
        await expect(lent.run("COPY (SELECT 1) TO PROGRAM 'id'")).rejects.toThrow(
            SHARED_LOGIN_TOO_STRONG
        );
        expect(own.run).toHaveBeenCalledTimes(1);
    });

    it("refuses when what the login may do cannot be read", async () => {
        const own = driver(() => {
            throw new Error("denied");
        });
        await expect(borrowed(address("postgres"), own).run("SELECT 1")).rejects.toThrow(
            SHARED_LOGIN_TOO_STRONG
        );
    });

    it("runs a statement on a plain login, asking about it once", async () => {
        const own = driver((statement) => result([[statement.includes("rolsuper") ? false : 7]]));
        const lent = borrowed(address("postgres"), own);
        expect((await lent.run("SELECT 7"))[0]?.rows).toEqual([[7]]);
        await lent.run("SELECT 7");
        expect(own.run).toHaveBeenCalledTimes(3);
    });

    it("keeps a MySQL connection to the database it names", async () => {
        const own = driver(() => [], {
            namespaces: async () =>
                ["shop", "payroll", "mysql"].map((name) => ({ name, kind: "database" as const }))
        });
        const lent = borrowed(address("mysql"), own);
        expect((await lent.namespaces()).map((entry) => entry.name)).toEqual(["shop"]);
        await expect(lent.relations("payroll")).rejects.toThrow();
    });
});

describe("what a MySQL login holds", () => {
    it.each([
        [["GRANT USAGE ON *.* TO `a`@`%`", "GRANT ALL PRIVILEGES ON `shop`.* TO `a`@`%`"], true],
        [["GRANT USAGE ON *.* TO `a`@`%`", "GRANT SELECT ON `my\\_shop`.`t` TO `a`@`%`"], true],
        [["GRANT SELECT, FILE ON *.* TO `a`@`%`"], false],
        [["GRANT ALL PRIVILEGES ON *.* TO `root`@`%` WITH GRANT OPTION"], false],
        [["GRANT SELECT ON `mysql`.* TO `a`@`%`"], false],
        [["GRANT SELECT ON `%`.* TO `a`@`%`"], false],
        [["GRANT `app_role`@`%` TO `a`@`%`"], false],
        [["GRANT PROXY ON ``@`` TO `root`@`localhost`"], false],
        [[], false]
    ])("%j", (lines, plain) => {
        expect(mysqlGrantsArePlain(lines)).toBe(plain);
    });
});

describe("a shared MongoDB or Redis connection", () => {
    it("takes the commands that read a collection of its own database", () => {
        expect(mongoReads('{"find":"users","limit":1}', "shop")).toBe(true);
        expect(mongoReads('{"getParameter":"*"}', "shop")).toBe(false);
        expect(mongoReads('{"find":"system.users"}', "shop")).toBe(false);
        expect(mongoReads('{"aggregate":1,"pipeline":[]}', "shop")).toBe(false);
        expect(mongoReads('{"find":"users","$db":"admin"}', "shop")).toBe(false);
        expect(mongoReads('{"find":"users"}', "admin")).toBe(false);
        expect(mongoReads('{"find":"users"}', null)).toBe(false);
    });

    it("takes the Redis commands that read keys, and not the ones that read the server", async () => {
        expect(redisReads("GET a\nHGETALL b")).toBe(true);
        expect(redisReads("GET a\nCONFIG GET requirepass")).toBe(false);
        expect(redisReads("acl list")).toBe(false);
        const own = driver(() => [], { shape: "keyvalue" });
        await expect(borrowed(address("redis"), own).run("CONFIG GET *")).rejects.toThrow(
            SHARED_COMMAND_REFUSED
        );
        expect(own.run).not.toHaveBeenCalled();
    });
});
