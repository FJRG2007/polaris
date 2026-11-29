import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The mDNS responder image copies its modules one COPY at a time, and a module
 * the responder imports that the image does not carry is a container that
 * cannot start (BUG-0101): no `polaris.local`, no LAN address for the
 * dashboard, and no neighbour table, so every followed NAS is refused.
 */
describe("the mDNS responder image", () => {
    const dir = join(__dirname, "..", "..", "..", "..", "mdns");
    const dockerfile = readFileSync(join(dir, "Dockerfile"), "utf8");
    const copied = [...dockerfile.matchAll(/^COPY (.+) \.\/$/gm)].flatMap((match) =>
        match[1]!.split(/\s+/)
    );
    const ships = (file: string) =>
        copied.some((entry) =>
            entry.includes("*")
                ? new RegExp(`^${entry.replace(/\./g, "\\.").replace(/\*/g, "[^/]*")}$`).test(file)
                : entry === file
        );

    /** Every local module reachable from the entry point. */
    function reachable(entry: string, seen = new Set<string>()): Set<string> {
        if (seen.has(entry)) return seen;
        seen.add(entry);
        const text = readFileSync(join(dir, entry), "utf8");
        for (const match of text.matchAll(/from "\.\/([^"]+)"/g)) reachable(match[1]!, seen);
        return seen;
    }

    it("carries every module the responder imports", () => {
        const missing = [...reachable("responder.mjs")].filter((file) => !ships(file));
        expect(missing).toEqual([]);
    });
});
