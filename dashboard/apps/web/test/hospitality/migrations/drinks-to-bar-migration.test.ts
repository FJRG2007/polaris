/**
 * The drinks-to-bar backfill moves only what was never picked: a category on
 * the default kitchen route whose name is a drinks one. It matches the same
 * words as the screen and the server (model/stations defaultRoute), leaves a
 * venue whose bar was taken away alone, and writes what it moved to every
 * venue's audit log so it can be put back.
 *
 * No PostgreSQL here: the statement is read, not run, and its word match is
 * replayed in JavaScript the way PostgreSQL reads it (\m and \M are word edges).
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DRINK_WORDS, FOOD_WORDS, defaultRoute } from "@polaris-app/hospitality/src/model/stations";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290208000200_hospitality_drinks_to_bar/migration.sql"), "utf8");
const code = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");

/** The two alternations the statement matches: the drinks words, then the food words. */
function alternations(): string[][] {
    return [...code.matchAll(/~ '\\m\(([a-z0-9|]+)\)\\M'/g)].map((m) => m[1]!.split("|"));
}

/** The statement's translate() pair, applied as PostgreSQL does, then lower(). */
function folded(name: string): string {
    const pair = /translate\(c\."name", '([^']+)', '([^']+)'\)/.exec(code);
    if (!pair) throw new Error("no translate()");
    const [from, to] = [Array.from(pair[1]!), Array.from(pair[2]!)];
    return Array.from(name).map((ch) => { const at = from.indexOf(ch); return at === -1 ? ch : to[at]!; }).join("").toLowerCase();
}

/** Whether the statement moves a kitchen category of this name. */
function moves(name: string): boolean {
    const [drinks, food] = alternations();
    const has = (words: string[]) => new RegExp(`(^|[^a-z0-9_])(${words.join("|")})($|[^a-z0-9_])`).test(folded(name));
    return has(drinks!) && !has(food!);
}

describe("hospitality drinks-to-bar migration", () => {
    it("matches exactly the words the screen and the server use", () => {
        const [drinks, food] = alternations();
        expect(drinks).toEqual([...DRINK_WORDS]);
        expect(food).toEqual([...FOOD_WORDS]);
    });

    it("moves the same categories a new one would start at the bar with", () => {
        const names = ["Refrescos", "Cervezas", "Soft drinks", "Cafés", "Vinos y cavas", "Cócteles", "Zumos naturales", "Aguas", "CAÑAS", "Bebidas calientes",
            "Carnes", "Tapas y bebidas", "Cafés y postres", "Postres", "Pescados", "Entrantes", "Hamburguesas", "Desayunos", "Pollo al vino", "Ginger"];
        for (const name of names) expect(moves(name), name).toBe(defaultRoute(name) === "bar");
    });

    it("only rewrites the default kitchen route, never a picked one or a product's own", () => {
        expect(code).toMatch(/UPDATE "HospitalityCategory" c\s+SET "station" = 'bar'\s+WHERE c\."station" = 'kitchen'/);
        expect(code).not.toMatch(/UPDATE "HospitalityProduct"/);
        expect(code).not.toMatch(/\b(DROP|DELETE|TRUNCATE|RENAME|ALTER)\b/i);
    });

    it("does nothing while any venue with stations has no bar to send drinks to", () => {
        expect(code).toContain(`NOT EXISTS (SELECT 1 FROM "HospitalityStation" s WHERE s."venueId" = v."id" AND s."kind" = 'bar')`);
        expect(code).toContain(`EXISTS (SELECT 1 FROM "HospitalityStation" s WHERE s."venueId" = v."id")`);
    });

    it("records what moved in every venue's audit log, and nothing when nothing moved", () => {
        expect(code).toContain(`INSERT INTO "HospitalityAuditEvent"`);
        expect(code).toContain("'category.route'");
        expect(code).toContain("WHERE EXISTS (SELECT 1 FROM changed)");
        expect(code).toContain(`RETURNING c."id", c."name"`);
    });
});
