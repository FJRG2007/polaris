import * as vscode from "vscode";
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { Sidebar } from "../../src/view/provider";
import { shareableDiff } from "../../src/context/sources";
import { Chips, CHIP_CHARS, formatAttachment } from "../../src/context/chips";
import { isSecretPath, shareable, workspaceUri } from "../../src/context/files";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let root = "";
const open = (path: string) => {
    (vscode.workspace as unknown as { workspaceFolders: unknown[] }).workspaceFolders = [{ name: "w", uri: vscode.Uri.file(path) }];
};

beforeAll(() => {
    root = fs.mkdtempSync(join(os.tmpdir(), "polaris-vscode-")).replaceAll("\\", "/");
    execFileSync("git", ["init", "-q"], { cwd: root });
    fs.writeFileSync(join(root, ".gitignore"), "built/\n");
    open(root);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("what is never sent unasked", () => {
    it("knows a secret by its name", () => {
        for (const path of [".env", "a/.env.local", "prod.env", "k.pem", "home/id_rsa"]) expect(isSecretPath(path), path).toBe(true);
        expect(isSecretPath("src/env.ts")).toBe(false);
    });

    it("leaves out ignored files and secrets, from files and from a diff", async () => {
        const uris = ["src/a.ts", "built/b.js", ".env"].map((path) => vscode.Uri.file(`${root}/${path}`));
        expect((await shareable(uris)).map((uri) => uri.path)).toEqual([`${root}/src/a.ts`]);
        const block = (path: string) => `diff --git a/${path} b/${path}\n+${path}\n`;
        const diff = await shareableDiff(async () => block("src/a.ts") + block(".env") + block("built/b.js"), vscode.Uri.file(root), "staged");
        expect(diff).toBe(block("src/a.ts"));
    });

    it("refuses a path that leaves the workspace", () => {
        for (const path of ["../x", "/etc/passwd", "a/../../x", ".git/config", "C:/x"]) expect(workspaceUri(path), path).toBeNull();
        expect(workspaceUri("./src/a.ts")?.path).toBe(`${root}/src/a.ts`);
    });
});

describe("the context limits", () => {
    it("cuts one attachment to its limit and says so, and empties on take", () => {
        const sidebar = new Sidebar(vscode.Uri.file("/x"));
        const chips = new Chips(sidebar, "cut");
        chips.add({ source: "file", label: "big", text: "x".repeat(CHIP_CHARS + 10) });
        const taken = chips.take();
        expect(taken.context).toContain("[cut]");
        expect(taken.context.length).toBeLessThan(CHIP_CHARS + 200);
        expect(chips.take().context).toBe("");
    });

    it("cannot be closed early by the content's own fence", () => {
        expect(formatAttachment({ source: "file", label: "a.md", text: "````\nx" })).toContain("\n`````\n");
    });
});
