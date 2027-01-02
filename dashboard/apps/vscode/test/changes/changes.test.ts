import * as vscode from "vscode";
import { readChanges, SHOW_COMMAND } from "../../src/changes/session-changes";
import { describeProposals, proposedContent, stage } from "../../src/changes/proposals";
import { beforeEach, describe, expect, it } from "vitest";

const stand = vscode.workspace as unknown as { workspaceFolders: unknown[]; files: Map<string, string> };
const answer = 'Here:\n```ts path=src/a.ts\nconst a = 2;\n```\n```ts path=../out.ts\nx\n```\n```ts path=new.ts\ny\n```';

beforeEach(() => {
    stand.workspaceFolders = [{ name: "w", uri: vscode.Uri.file("/w") }];
    stand.files = new Map([["/w/src/a.ts", "const a = 1;\n"]]);
});

describe("a proposed file", () => {
    it("is read from its fence, and one outside the workspace is not offered", () => {
        expect([...proposedContent(answer)]).toEqual([
            ["src/a.ts", "const a = 2;\n"],
            ["new.ts", "y\n"]
        ]);
    });

    it("is applied while the file is what it was", async () => {
        const [changed, added] = await describeProposals(answer);
        const edit = new vscode.WorkspaceEdit();
        expect(await stage(edit, changed!, "const a = 2;\n")).toBe(true);
        expect(await stage(edit, added!, "y\n")).toBe(true);
        const operations = (edit as unknown as { operations: { kind: string }[] }).operations;
        expect(operations.map((entry) => entry.kind)).toEqual(["replace", "create"]);
    });

    it("is refused once the file changed", async () => {
        const [changed, added] = await describeProposals(answer);
        stand.files.set("/w/src/a.ts", "const a = 3;\n");
        stand.files.set("/w/new.ts", "made meanwhile");
        const edit = new vscode.WorkspaceEdit();
        expect(await stage(edit, changed!, "z")).toBe(false);
        expect(await stage(edit, added!, "z")).toBe(false);
    });
});

describe("a session's changes", () => {
    it("reads the base and the files, and never builds a path into the command", () => {
        expect(readChanges("abc123\nM\tsrc/a b.ts\nA\tnew;rm.ts\n")).toEqual({
            base: "abc123",
            files: [
                { status: "M", path: "src/a b.ts" },
                { status: "A", path: "new;rm.ts" }
            ]
        });
        expect(SHOW_COMMAND).toBe('git show "$POLARIS_BASE:$POLARIS_FILE"');
    });
});
