import { describe, expect, it } from "vitest";
import {
    contentsCommand,
    countRowsCommand,
    parseContents,
    withCounts,
    type ContentsTarget
} from "../src/schemas/database-contents.js";

const target = (engine: ContentsTarget["engine"]): ContentsTarget => ({
    engine,
    database: "shop",
    adminUser: "root",
    adminPassword: "test-password"
});

describe("what a database holds", () => {
    it("reads names and counts, and leaves out the warning a client prints", () => {
        expect(
            parseContents(
                "mysql: [Warning] Using a password on the command line interface can be insecure.\norders\t12\r\nodd name\n\n"
            )
        ).toEqual([
            { name: "orders", rows: 12 },
            { name: "odd name", rows: null }
        ]);
    });

    it("counts MySQL tables for real, a hostile name included, within a time limit", () => {
        const command = countRowsCommand(target("mysql"), ["orders", "a`; DROP TABLE x"]);
        const sql = command!.argv.at(-1)!;
        expect(sql).toContain("max_execution_time=20000");
        expect(sql).toContain("SELECT 0, COUNT(*) FROM `orders`");
        expect(sql).toContain("FROM `a``; DROP TABLE x`");
        expect(countRowsCommand(target("mariadb"), ["a"])!.argv.at(-1)).toContain("max_statement_time=20;");
    });

    it("counts nothing where the engine already said, or where there are too many", () => {
        expect(countRowsCommand(target("postgres"), ["a"])).toBeNull();
        expect(countRowsCommand(target("mysql"), [])).toBeNull();
        expect(countRowsCommand(target("mysql"), Array.from({ length: 301 }, (_, at) => `t${at}`))).toBeNull();
    });

    it("says a table was not counted rather than that it is empty", () => {
        const tables = parseContents("a\nb");
        expect(withCounts(tables, "0\t5\n")).toEqual([
            { name: "a", rows: 5 },
            { name: "b", rows: null }
        ]);
        expect(withCounts(tables, "")).toEqual([
            { name: "a", rows: null },
            { name: "b", rows: null }
        ]);
    });

    it("keeps every password out of the script text", () => {
        for (const engine of ["postgres", "redis"] as const) {
            const { argv } = contentsCommand(target(engine));
            expect(argv.filter((part) => part.includes("test-password"))).toHaveLength(1);
            expect(argv[0]).toBe("env");
        }
        expect(contentsCommand(target("mongo")).argv.at(-1)).toContain('getSiblingDB("shop")');
    });
});
