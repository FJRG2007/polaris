/**
 * A card's header is a column unless it says otherwise, so one that spreads its title
 * and buttons apart has to say it is a row: without it they stack in the middle.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const ROOT = join(import.meta.dirname, "../../src");

describe("a card header with something on each side", () => {
    it("is a row everywhere", () => {
        const stacked = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
            .filter((file) => file.endsWith(".tsx"))
            .flatMap((file) =>
                [
                    ...readFileSync(join(ROOT, file), "utf8").matchAll(
                        /<CardHeader\s+className="([^"]*justify-between[^"]*)"/g
                    )
                ]
                    .filter(([, classes]) => !/\bflex-row\b/.test(classes!))
                    .map(() => file)
            );
        expect(stacked).toEqual([]);
    });
});

describe("a card's content under its header", () => {
    it("keeps the space from the line between them", () => {
        const touching = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
            .filter((file) => file.endsWith(".tsx"))
            .filter((file) =>
                /<\/CardHeader>\s*<CardBody\s+className="[^"]*\bpt-0\b/.test(
                    readFileSync(join(ROOT, file), "utf8")
                )
            );
        expect(touching).toEqual([]);
    });
});
