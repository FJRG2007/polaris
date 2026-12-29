/**
 * How a database Polaris does not run is copied out and put back. The commands
 * were run against real PostgreSQL, MariaDB and MySQL servers when they were
 * written; what is pinned here is what those runs found and what must not be
 * lost: the tools match the server, a certificate that is checked stays checked,
 * and no value becomes part of a script.
 */

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
    clientDump,
    clientRefusal,
    clientRestore,
    clientTools,
    type ClientTarget,
    type ClientTls
} from "../src/schemas/database-external.js";

const OPEN: ClientTls = { mode: "disable", ca: null, cert: null, key: null };

function target(engine: ClientTarget["engine"], tls: ClientTls = OPEN): ClientTarget {
    return {
        engine,
        host: "db.example.test",
        port: 1234,
        database: "sho'p; rm",
        username: "reader",
        password: "p$w`d",
        authSource: "admin",
        tls
    };
}

/** The script a command runs, and everything handed to it beside the script. */
function parts(argv: readonly string[]): { script: string; values: readonly string[] } {
    const at = argv.indexOf("-c");
    return { script: argv[at + 1] ?? "", values: argv.slice(at + 2) };
}

describe("the tools for a server", () => {
    it.each([
        ["postgres", "PostgreSQL 17.2 (Debian 17.2-1.pgdg120+1) on x86_64", "postgres:17"],
        ["postgres", "PostgreSQL 18beta1 on x86_64", "postgres:18"],
        ["postgres", "PostgreSQL 9.6.24 on x86_64", "postgres:9.6"],
        ["mysql", "8.4.3", "mysql:8.4"],
        ["mysql", "8.0.35-0ubuntu0.22.04.1", "mysql:8.0"],
        ["mysql", "10.11.6-MariaDB-1:10.11.6", "mariadb:10.11"],
        ["mariadb", "5.5.5-10.6.16-MariaDB-log", "mariadb:10.6"],
        ["mongo", "MongoDB 7.0.14", "mongo:7.0"],
        ["redis", "Redis 6.2.7", "redis:8"]
    ] as const)("%s saying %s", (engine, said, image) => {
        expect(clientTools(engine, said)?.image).toBe(image);
    });

    it("are none when the server does not say what it is", () => {
        expect(clientTools("postgres", "PostgreSQL")).toBeNull();
        expect(clientTools("mysql", "MySQL")).toBeNull();
    });
});

describe("a connection's certificate", () => {
    const CHECKED: ClientTls = { mode: "verify-full", ca: "/c/ca.pem", cert: null, key: null };

    it("is checked by PostgreSQL's tools the way the connection says", () => {
        const { argv } = clientDump(target("postgres", CHECKED), "/tmp/x");
        expect(argv).toContain("PGSSLMODE=verify-full");
        expect(argv).toContain("PGSSLROOTCERT=/c/ca.pem");
    });

    it("is checked by MySQL's and MariaDB's", () => {
        expect(clientDump(target("mysql", CHECKED), "/tmp/x").argv).toEqual(
            expect.arrayContaining(["--ssl-mode=VERIFY_IDENTITY", "--ssl-ca=/c/ca.pem"])
        );
        expect(clientDump(target("mariadb", CHECKED), "/tmp/x").argv).toEqual(
            expect.arrayContaining(["--ssl", "--ssl-verify-server-cert", "--ssl-ca=/c/ca.pem"])
        );
        // MariaDB cannot check the authority alone, so it checks everything.
        expect(
            clientDump(target("mariadb", { ...CHECKED, mode: "verify-ca" }), "/tmp/x").argv
        ).toContain("--ssl-verify-server-cert");
    });

    it("is only left unchecked by MongoDB's tools when nothing asked for it", () => {
        const argv = clientDump(target("mongo", CHECKED), "/tmp/x").argv.join(" ");
        expect(argv).toContain("--sslCAFile=/c/ca.pem");
        expect(argv).not.toContain("AllowInvalid");
        const open = clientDump(target("mongo", { ...OPEN, mode: "require" }), "/tmp/x").argv;
        expect(open).toContain("--sslAllowInvalidCertificates");
    });

    it("refuses Redis when the name would go unchecked", () => {
        expect(clientRefusal(target("redis", CHECKED))).toMatch(/not the name on it/);
        expect(clientRefusal(target("redis", { ...CHECKED, mode: "verify-ca" }))).toBeNull();
        expect(clientRefusal(target("postgres", CHECKED))).toBeNull();
    });
});

describe("what reaches the shell", () => {
    it.each(["postgres", "mysql", "mariadb"] as const)("%s values stay out of the script", (engine) => {
        const commands = [
            clientDump(target(engine), "/tmp/x"),
            ...clientRestore(target(engine), "/tmp/x")
        ].filter((command) => command.argv.includes("-c"));
        expect(commands.length).toBeGreaterThan(1);
        for (const command of commands) {
            const { script } = parts(command.argv);
            for (const value of ["sho'p", "p$w`d", "reader", "db.example.test"])
                expect(script).not.toContain(value);
        }
    });
});

/** Run the filter a restore passes its dump through, on this machine. */
function filtered(program: string, dump: string): string {
    return execFileSync("awk", [program], { input: dump, encoding: "utf8" });
}
const hasAwk = (() => {
    try {
        execFileSync("awk", ["BEGIN { exit 0 }"]);
        return true;
    } catch {
        return false;
    }
})();

describe.skipIf(!hasAwk)("a PostgreSQL copy lands whole or not at all", () => {
    const load = clientRestore(target("postgres"), "/tmp/x")[1]!;
    const program = parts(load.argv).values.at(-1)!;
    const END = "-- PostgreSQL database dump complete\n";

    it("commits only once the copy's own last line was read", () => {
        expect(filtered(program, `SELECT 1;\n${END}`)).toMatch(/COMMIT;\n$/);
        const cut = filtered(program, "SELECT 1;\n");
        expect(cut).not.toContain("COMMIT;");
        expect(cut).toContain("RAISE EXCEPTION");
    });

    it("closes rows cut half way before failing", () => {
        expect(filtered(program, "COPY public.t (a) FROM stdin;\n1\n")).toMatch(
            /1\n\\\.\nDO .*RAISE EXCEPTION/
        );
    });

    it("takes off the transaction around large objects, and no other COMMIT", () => {
        const objects = "BEGIN;\n\nSELECT pg_catalog.lo_open('1', 131072);\nCOMMIT;\n";
        expect(filtered(program, objects + END).match(/COMMIT;/g)).toHaveLength(1);
        const body = "CREATE PROCEDURE p() AS $$\nBEGIN;\n\nCOMMIT;\n$$;\n";
        expect(filtered(program, body + END)).toContain(body);
    });

    it("leaves rows alone that look like something it removes", () => {
        const rows = "COPY public.t (a) FROM stdin;\nCOMMENT ON EXTENSION x\nCOMMIT;\n\\.\n";
        const out = filtered(program, `${rows}COMMENT ON EXTENSION citext IS 'x';\n${END}`);
        expect(out).toContain(rows);
        expect(out).not.toContain("citext");
    });
});

describe.skipIf(!hasAwk)("a MySQL copy", () => {
    const steps = clientRestore(target("mysql"), "/tmp/x");
    const { values } = parts(steps.at(-1)!.argv);
    const program = values.find((value) => value.includes("INSERT INTO"))!;

    it("loses who a view ran as, and never a character of a row", () => {
        // Newer MariaDB writes each row on its own line.
        const rows =
            "INSERT INTO `t` VALUES\n(1,'DEFINER=`a`@`b` x'),\n(2,'CREATE DEFINER=`a`@`b`');\n";
        const oneLine = "INSERT INTO `t` VALUES (1,'DEFINER=`a`@`b`');\n";
        const view = "/*!50013 DEFINER=`root`@`%` SQL SECURITY DEFINER */\n";
        const out = filtered(program, rows + oneLine + view);
        expect(out).toBe(`${rows}${oneLine}/*!50013  SQL SECURITY DEFINER */\n`);
    });

    it("is checked to be complete before anything is removed, and tables go last", () => {
        expect(steps.map((step) => step.describe)).toEqual([
            "Checking the copy is whole",
            "Removing the current contents",
            "Loading the copy"
        ]);
        const wipe = parts(steps[1]!.argv).values.find((value) => value.includes("DROP"))!;
        expect(wipe.indexOf("DROP VIEW")).toBeLessThan(wipe.indexOf("DROP TABLE"));
        expect(wipe.indexOf("ROUTINE_TYPE")).toBeLessThan(wipe.indexOf("DROP TABLE"));
    });
});

it("a Redis copy cannot be loaded into a server somebody else runs", () => {
    expect(clientRestore(target("redis"), "/tmp/x")).toEqual([]);
});
