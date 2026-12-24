/**
 * Every network entry point that answers without a session, an API key or a
 * signature is on a list a person wrote, with the reason.
 *
 * `scripts/exposure-inventory.mjs` walks every route under `src/app/api`, every
 * app bundle's routes, and every page outside the signed-in shell, and names the
 * gate each one stands behind. A route it cannot tie to a gate is "none". A new
 * route that lands as "none" fails here until someone reads it and either puts a
 * gate on it or adds it to `scripts/exposure-allowlist.json` with one line saying
 * why it is public. A listed route that gained a gate (or was deleted) fails too,
 * so the list never carries entries that mean nothing.
 */

import { describe, expect, it } from "vitest";
// @ts-expect-error - a plain script shared with the command line
import { allowlist, inventory } from "../../scripts/exposure-inventory.mjs";

interface Row {
    kind: string;
    url: string;
    file: string;
    gate: string;
    via: string;
    limited?: boolean;
}

const rows = inventory() as Row[];
const allowed = allowlist() as Record<string, string>;
const open = rows.filter((row) => row.gate === "none");

describe("the unauthenticated entry points", () => {
    it("finds the routes and pages to classify", () => {
        expect(rows.filter((row) => row.kind === "api").length).toBeGreaterThan(500);
        expect(rows.filter((row) => row.kind === "app-route").length).toBeGreaterThan(50);
        expect(rows.filter((row) => row.kind === "page").length).toBeGreaterThan(200);
    });

    it("has no route that is public without being listed", () => {
        const unlisted = open
            .filter((row) => !(row.file in allowed))
            .map((row) => `${row.url}  (${row.file})`);
        expect(
            unlisted,
            "add a gate, or list it in scripts/exposure-allowlist.json with a reason"
        ).toEqual([]);
    });

    it("lists only entries that are still public", () => {
        const still = new Set(open.map((row) => row.file));
        expect(Object.keys(allowed).filter((file) => !still.has(file))).toEqual([]);
    });

    it("gives every entry a one-line reason", () => {
        for (const [file, reason] of Object.entries(allowed)) {
            expect(reason.trim().length, file).toBeGreaterThan(15);
            expect(reason, file).not.toMatch(/[\r\n]/);
        }
    });
});
