/**
 * Your computers left Account for Polar Code's place picker, and this repo
 * fixes links instead of forwarding old addresses: no page may stay at
 * /account/computers, and nothing in the dashboard, its messages or the docs
 * may still point there.
 */

import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const WEB = resolve(import.meta.dirname, "../../..");
const REPO = resolve(WEB, "../../..");
const ROOTS = [join(WEB, "src"), join(WEB, "messages"), join(REPO, "docs"), join(REPO, "clients/desktop/src")];
const OLD = "/account/computers";

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, out);
        else if (/\.(ts|tsx|json|md|mjs)$/.test(name)) out.push(path);
    }
    return out;
}

describe("Your computers lives in Polar", () => {
    it("has no page under Account", () => {
        expect(existsSync(join(WEB, "src/app/(app)/account/computers"))).toBe(false);
    });

    it("leaves no link to the old address", () => {
        const found = ROOTS.filter((root) => existsSync(root))
            .flatMap((root) => walk(root))
            .filter((file) => readFileSync(file, "utf8").includes(OLD))
            .map((file) => file.slice(REPO.length + 1));
        expect(found).toEqual([]);
    });
});
