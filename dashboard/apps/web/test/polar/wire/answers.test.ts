import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `readPoll`, `sendAction` and `postLifecycle` read `value` out of an answer.
 * A route that sends its body bare hands the screen nothing, and the screen
 * says the press failed although the server did it.
 */
const ROUTES = [
    "board-statuses",
    "code/branch-prefix",
    "code/job-notes",
    "code/launch-options",
    "code/purge",
    "github-projects",
    "issues"
];

/** An answer carrying only a refusal under a failing status, which the caller
 *  reads as a rejected request and never opens. */
const REFUSAL = /^NextResponse\.json\(\s*\{ error: [^}]*\}, \{ status:/;

describe("answers a screen can read", () => {
    it.each(ROUTES)("%s sends nothing bare", (route) => {
        const source = fs.readFileSync(
            path.resolve(__dirname, "../../../src/app/api/polar", route, "route.ts"),
            "utf8"
        );
        const bare = (source.match(/NextResponse\.json\([^;]*;/g) ?? []).filter(
            (answer) => !REFUSAL.test(answer)
        );
        expect(bare).toEqual([]);
        expect(source).toMatch(/wireAnswer\(/);
    });
});
