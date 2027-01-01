/** Only what names a server is changed, whatever else shares its word. */

import { describe, expect, it } from "vitest";
import { rewire, type Move } from "@/lib/deploy/platform-import/rewire";

const run = (key: string, value: string, ...moves: Move[]) => rewire([{ key, value }], moves)[0]?.value;
const db: Move = { aliases: ["postgres"], host: "polaris-db" };

describe("addresses in variables", () => {
    it("changes the server and nothing else that shares its name", () => {
        expect(run("DATABASE_URL", "postgres://postgres:postgres@postgres:5432/postgres", db)).toBe(
            "postgres://postgres:postgres@polaris-db:5432/postgres"
        );
        expect(run("DB_CONNECTION", "postgres", db)).toBe("postgres");
        expect(run("DB_USERNAME", "postgres", db)).toBe("postgres");
        expect(run("DB_HOST", "postgres", db)).toBe("polaris-db");
        expect(run("IMAGE", "postgres:16-alpine", db)).toBe("postgres:16-alpine");
        expect(run("NOTE", "my-postgres:5432", db)).toBe("my-postgres:5432");
    });

    it.each([
        ["host=postgres port=5432 dbname=x", "host=polaris-db port=5432 dbname=x"],
        ["Server=postgres;Database=x", "Server=polaris-db;Database=x"],
        ["jdbc:postgresql://postgres/x", "jdbc:postgresql://polaris-db/x"],
        ["u:p@tcp(postgres:3306)/x", "u:p@tcp(polaris-db:3306)/x"],
        ["redis://postgres:1,postgres:2", "redis://polaris-db:1,polaris-db:2"],
        ["postgres:5432", "polaris-db:5432"]
    ])("reads %s", (value, wanted) => expect(run("X", value, db)).toBe(wanted));

    it("follows the port a name answered at there", () => {
        const api: Move = { aliases: ["api", "api.shop.svc"], host: "api", ports: { 80: 8080 } };
        expect(run("URL", "http://api/v1", api)).toBe("http://api:8080/v1");
        expect(run("URL", "http://api.shop.svc:80/v1", api)).toBe("http://api:8080/v1");
        expect(run("URL", "http://api:9090", api)).toBe("http://api:9090");
    });

    it("takes a platform's own id wherever it stands alone", () => {
        const id = "kw8s4gc0okws4w0";
        expect(run("ANY", id, { aliases: [id], host: "db" })).toBe("db");
    });

    it("changes an account only in a service that talks to that database", () => {
        const move: Move = {
            aliases: ["old"],
            host: "new",
            account: { password: ["short/1", "generated"], username: ["my-user", "app"], database: ["my-db", "my_db"] }
        };
        const talks = [
            { key: "URL", value: "postgres://my-user:short%2F1@old:5432/my-db?ssl=1" },
            { key: "PGPASSWORD", value: "short/1" },
            { key: "DB_NAME", value: "my-db" },
            { key: "TITLE", value: "my-db" }
        ];
        expect(rewire(talks, [move]).map((entry) => entry.value)).toEqual([
            "postgres://app:generated@new:5432/my_db?ssl=1",
            "generated",
            "my_db",
            "my-db"
        ]);
        expect(rewire([{ key: "OTHER", value: "short/1" }], [move])[0]?.value).toBe("short/1");
    });
});
