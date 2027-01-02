// @vitest-environment jsdom
/** The files of a session in the workbench: what is unsaved, what moved, and
 *  how git's status is drawn. */

import * as bench from "@/lib/polar/workbench/layout";
import * as view from "@/lib/polar/workbench/git-view";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckoutStatus } from "@/lib/agents/checkout-status";

const SESSION = "6f1b7a52-0f0e-4c62-9d6e-1d2f3a4b5c6d";
const clean: CheckoutStatus = {
    branch: "main",
    upstream: null,
    ahead: 0,
    behind: 0,
    hasRemote: false,
    doing: null,
    staged: [],
    changed: [],
    untracked: [],
    conflicts: [],
    truncated: false
};

describe("what is typed and not saved", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.resetModules();
    });

    it("is there again after a reload, and follows a file that moved", async () => {
        const before = await import("@/lib/polar/workbench/file-drafts");
        before.setDraft(before.fileKey(SESSION, "src/a.ts"), { text: "typed", version: "v1" });
        before.setDraft(before.fileKey(SESSION, "srcs/b.ts"), { text: "other", version: "v2" });
        vi.resetModules();
        const drafts = await import("@/lib/polar/workbench/file-drafts");
        expect(drafts.draftOf(drafts.fileKey(SESSION, "src/a.ts"))).toEqual({
            text: "typed",
            version: "v1"
        });
        drafts.moveDrafts(SESSION, "src", "lib");
        expect(drafts.draftOf(drafts.fileKey(SESSION, "lib/a.ts"))?.text).toBe("typed");
        expect(drafts.draftOf(drafts.fileKey(SESSION, "src/a.ts"))).toBeNull();
        expect(drafts.draftOf(drafts.fileKey(SESSION, "srcs/b.ts"))?.text).toBe("other");
        drafts.moveDrafts(SESSION, "lib", null);
        drafts.setDraft(drafts.fileKey(SESSION, "srcs/b.ts"), null);
        expect(Object.keys(sessionStorage).filter((key) => key.startsWith("polar.file:"))).toEqual(
            []
        );
    });

    it("keeps every line ending a file had", async () => {
        const { forEditor, fromEditor } = await import("@/lib/polar/workbench/file-drafts");
        for (const raw of ["a\r\nb\r\n", "a\nb", "a\r\nb\nc", "\nb\r\n", "", "a\rb"]) {
            const { text, crlf } = forEditor(raw);
            expect(fromEditor(text, crlf)).toBe(raw);
        }
        expect(forEditor("a\r\nb").text).toBe("a\nb");
    });
});

describe("files that move", () => {
    it("takes the open tabs along, and closes those of what was deleted", () => {
        const file = (path: string): bench.TabTarget => ({
            kind: "file",
            sessionId: SESSION,
            path
        });
        let layout = bench.emptyLayout();
        for (const path of ["src/a.ts", "src/b.ts", "srcs/c.ts"])
            layout = bench.openTab(layout, file(path));
        layout = bench.closeTabs(layout, [bench.findTarget(layout, file("src/b.ts"))!.tab.id]);
        const moved = bench.movePaths(layout, SESSION, "src", "lib");
        expect(bench.findTarget(moved, file("lib/a.ts"))).not.toBeNull();
        expect(bench.findTarget(moved, file("srcs/c.ts"))).not.toBeNull();
        expect(moved.closed).toEqual([]);
        const deleted = bench.movePaths(moved, SESSION, "lib/a.ts", null);
        expect(deleted.groups[0]!.tabs.map((tab) => tab.target)).toEqual([file("srcs/c.ts")]);
        expect(deleted.closed).toEqual([]);
    });

    it("names a copy so nothing is written over", () => {
        const taken = new Set(["src/a copy.ts", ".env copy"]);
        const has = (path: string) => taken.has(path);
        expect(view.copyName("src/a.ts", "copy", has)).toBe("src/a copy 2.ts");
        expect(view.copyName(".env", "copy", has)).toBe(".env copy 2");
        expect(view.copyName("a.b/Makefile", "copy", has)).toBe("a.b/Makefile copy");
    });
});

describe("git's marks", () => {
    it("marks a folder by the most pressing thing in it", () => {
        const { files, folders } = view.marksOf({
            ...clean,
            staged: [{ path: "src/a.ts", code: "added" }],
            changed: [{ path: "src/a.ts", code: "modified" }],
            untracked: ["src/new/b.ts"],
            conflicts: [{ path: "lib/c.ts", code: "bothModified" }]
        });
        expect(files.get("src/a.ts")?.letter).toBe("M");
        expect(files.get("src/new/b.ts")?.letter).toBe("U");
        expect(Object.fromEntries(folders)).toEqual({
            src: "changed",
            "src/new": "added",
            lib: "conflict"
        });
    });
});
