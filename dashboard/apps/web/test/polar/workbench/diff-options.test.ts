import { describe, expect, it } from "vitest";
import * as changes from "@/lib/agents/session-changes";

const input = { workdir: "/session/repo", baseRef: "main" };

describe("comparing against something else", () => {
    it("accepts branch names and the uncommitted word", () => {
        for (const ref of ["main", "feat/a-b_c.1", changes.UNCOMMITTED])
            expect(changes.safeCompareRef(ref)).toBe(true);
    });

    it("refuses anything git or a shell would read as more than a name", () => {
        for (const ref of ["", "-x", "/a", "a..b", "a b", "a~1", "a^", "a:b", "a\nb", "a/"])
            expect(changes.safeCompareRef(ref)).toBe(false);
    });

    it("never swaps a chosen branch for another", () => {
        const script = changes.listChangesScript({ ...input, offset: 0, compare: "dev" });
        expect(script).toContain("refs/remotes/origin/$ref");
        expect(script).not.toContain("reflog");
    });

    it("passes the reading options to git", () => {
        const script = changes.fileDiffScript({
            ...input,
            path: "a.ts",
            offset: 0,
            ignoreSpace: true,
            full: true
        });
        expect(script).toContain("--no-color -w -U100000");
    });

    it("reads the branches once each, and nothing from a cut answer", () => {
        const lines = [
            "polaris-changes: ref refs/remotes/origin/HEAD",
            "polaris-changes: ref refs/remotes/origin/main",
            "polaris-changes: ref refs/heads/main",
            "polaris-changes: ref refs/heads/feat/x"
        ];
        expect(changes.parseCompareRefs([...lines, "polaris-changes: refs"].join("\n"))).toEqual([
            "main",
            "feat/x"
        ]);
        expect(changes.parseCompareRefs(lines.join("\n"))).toBeNull();
    });

    it("only streams and removes a file the script itself made", () => {
        expect(changes.parseBaseBlob("polaris-changes: blob 3 /tmp/polaris-blob.Ab12cd")).toEqual({
            kind: "blob",
            size: 3,
            file: "/tmp/polaris-blob.Ab12cd"
        });
        expect(changes.parseBaseBlob("polaris-changes: blob 3 /etc/passwd")).toBeNull();
        expect(changes.parseBaseBlob("polaris-changes: gone")).toEqual({ kind: "missing" });
    });
});
