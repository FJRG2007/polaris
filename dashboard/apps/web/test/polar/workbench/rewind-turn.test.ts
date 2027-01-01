import { describe, expect, it } from "vitest";
import { rewindCommand, rewindTurnId } from "@/lib/polar/code-rewind";

const turns = [
    { id: "c3", label: "run the tests" },
    { id: "c2", label: "add a login page" },
    { id: "c1", label: "run the tests" }
];

describe("rewindTurnId", () => {
    it("finds the snapshot of a prompt, counting repeats from the newest", () => {
        expect(rewindTurnId(turns, "add  a login\npage")).toBe("c2");
        expect(rewindTurnId(turns, "run the tests")).toBe("c3");
        expect(rewindTurnId(turns, "run the tests", 2)).toBe("c1");
    });

    it("reads past the note a prompt carries after an undo", () => {
        const sent =
            '[Polaris: the files in this checkout were put back to how they were before the message "x". Treat that message and everything after it as undone.]\n\nadd a login page';
        expect(rewindTurnId(turns, sent)).toBe("c2");
    });

    it("guesses nothing", () => {
        expect(rewindTurnId(turns, "delete the database")).toBeNull();
        expect(rewindTurnId(turns, "   ")).toBeNull();
    });
});

describe("rewindCommand", () => {
    it("says what to rewind", () => {
        expect(rewindCommand("fix", 1, "both")).toMatch(/^\/rewind #[0-9a-f]{8} both$/);
    });
});
