import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";

vi.mock("@/lib/agents/session-ports", () => ({ withContainerPorts: vi.fn() }));
vi.mock("@/lib/agents/session-service", () => ({ sessionPlacement: vi.fn() }));
vi.mock("@/lib/agents/session-work", () => ({ DEFAULT_WORKDIR: "/session/repo" }));

const { checkoutPath, LIST_FILES_SCRIPT } = await import("@/lib/agents/session-files");

describe("a path a reader asks to open in a session's checkout", () => {
    it("keeps a path inside the checkout", () => {
        expect(checkoutPath("src/app.ts")).toBe("src/app.ts");
        expect(checkoutPath("./README.md")).toBe("README.md");
    });

    it("refuses one that leaves it or names the whole machine", () => {
        for (const path of ["../etc/passwd", "src/../../x", "/etc/passwd", "", "a//b", "a\nb"]) {
            expect(checkoutPath(path)).toBeNull();
        }
    });
});

describe("the files of a session", () => {
    const listed = (folder: string): string[] => {
        const out = join(mkdtempSync(join(tmpdir(), "polaris-list-")), "files.txt");
        execFileSync("sh", ["-c", LIST_FILES_SCRIPT, "sh", folder, out]);
        return readFileSync(out, "utf8").split("\n").filter(Boolean).sort();
    };
    const workspace = (): string => {
        const folder = mkdtempSync(join(tmpdir(), "polaris-space-"));
        mkdirSync(join(folder, "src"));
        mkdirSync(join(folder, "node_modules", "left"), { recursive: true });
        writeFileSync(join(folder, "notes.md"), "a");
        writeFileSync(join(folder, "src", "app.ts"), "b");
        writeFileSync(join(folder, "node_modules", "left", "index.js"), "c");
        return folder;
    };

    it("lists a workspace opened with no repository", () => {
        expect(listed(workspace())).toEqual(["notes.md", "src/app.ts"]);
    });

    it("lists a checkout as git sees it", () => {
        const folder = workspace();
        execFileSync("git", ["init", "-q"], { cwd: folder });
        writeFileSync(join(folder, ".gitignore"), "node_modules\nnotes.md\n");
        writeFileSync(join(folder, "src", "año.ts"), "d");
        expect(listed(folder)).toEqual([".gitignore", "src/app.ts", "src/año.ts"]);
    });
});
