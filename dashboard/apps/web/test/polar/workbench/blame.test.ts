import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { parseBlame } from "@/lib/polar/workbench/blame";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { blameScript, saidBy } from "@/lib/agents/checkout-scripts";

const A = "a".repeat(40);
const ZERO = "0".repeat(40);

describe("who wrote each line", () => {
    it("reads a commit once and names every line it owns", () => {
        const lines = parseBlame(
            [
                `${A} 1 1 2`,
                "author Ada",
                "author-time 100",
                "summary first",
                "filename a.txt",
                "\tone",
                `${A} 2 2`,
                "\ttwo",
                `${ZERO} 3 3 1`,
                "author Not Committed Yet",
                "\tthree"
            ].join("\n")
        );
        expect(lines.map((line) => line.commit)).toEqual(["aaaaaaaa", "aaaaaaaa", ""]);
        expect(lines[1]).toMatchObject({ author: "Ada", at: 100, summary: "first" });
    });

    it("runs in a real checkout", () => {
        const repo = mkdtempSync(join(tmpdir(), "polaris-blame-"));
        try {
            const git = (...args: string[]) =>
                execFileSync("git", ["-C", repo, "-c", "user.name=Ada", "-c", "user.email=a@example.com", ...args], { windowsHide: true });
            git("init", "-q");
            writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
            git("add", "a.txt");
            git("commit", "-qm", "first");
            const answer = (path: string) =>
                saidBy(execFileSync("sh", ["-c", blameScript(repo.replace(/\\/g, "/"), path)], { windowsHide: true }).toString());
            const said = answer("a.txt");
            expect(said?.word).toBe("blame");
            const text = gunzipSync(Buffer.from(said!.after.trim(), "base64")).toString("utf8");
            expect(parseBlame(text).map((line) => line.author)).toEqual(["Ada", "Ada"]);
            writeFileSync(join(repo, "new.txt"), "x\n");
            expect(answer("new.txt")?.word).toBe("untracked");
            expect(answer("gone.txt")?.word).toBe("gone");
        } finally {
            rmSync(repo, { recursive: true, force: true });
        }
    });
});
