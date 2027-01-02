/**
 * Files a chat answer proposes: compared in the editor's own diff, and applied
 * as an edit the person can undo. One is refused when the file is no longer
 * what it was when proposed.
 */

import * as vscode from "vscode";
import { showDiff } from "./virtual";
import { createHash } from "node:crypto";
import { segments } from "../view/segments";
import { workspaceUri } from "../context/files";
import type { Sidebar } from "../view/provider";
import type { ChatMessage, ProposedFile } from "../view/protocol";

export const PROPOSAL_PROMPT =
    "You are helping inside a code editor. When you propose changing or creating a file, give its complete new content in one fenced code block whose info string is the language followed by path=<workspace relative path>. Never give a partial file in such a block.";

/** Each file a message proposes, with its content; the last block for a path wins. */
export function proposedContent(text: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const part of segments(text)) {
        const path = part.code ? /(?:^|\s)path=("[^"]+"|\S+)/.exec(part.info)?.[1]?.replace(/^"|"$/g, "") : undefined;
        // `segments` drops the final newline a file ends with.
        if (path && workspaceUri(path)) out.set(path, part.text.endsWith("\n") ? part.text : `${part.text}\n`);
    }
    return out;
}

const NEW = "new";
export const fingerprint = (text: string | null): string =>
    text === null ? NEW : createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex");

/** The file's text as the editor holds it, unsaved edits included; null when there is none. */
async function current(uri: vscode.Uri): Promise<vscode.TextDocument | null> {
    try {
        await vscode.workspace.fs.stat(uri);
    } catch {
        return null;
    }
    return vscode.workspace.openTextDocument(uri);
}

export async function describeProposals(text: string): Promise<ProposedFile[]> {
    const files: ProposedFile[] = [];
    for (const path of proposedContent(text).keys()) {
        const document = await current(workspaceUri(path)!);
        files.push({ path, status: "pending", base: fingerprint(document?.getText() ?? null) });
    }
    return files;
}

/** Add one file to the edit, or false when it changed since it was proposed. */
export async function stage(edit: vscode.WorkspaceEdit, file: ProposedFile, content: string): Promise<boolean> {
    const uri = workspaceUri(file.path);
    if (!uri) return false;
    const document = await current(uri);
    if (fingerprint(document?.getText() ?? null) !== file.base) return false;
    if (!document) edit.createFile(uri, { contents: new TextEncoder().encode(content), overwrite: false });
    else
        edit.replace(
            uri,
            document.validateRange(new vscode.Range(0, 0, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)),
            content
        );
    return true;
}

export function registerProposals(sidebar: Sidebar, save: () => Promise<void>): void {
    const find = (id: string): ChatMessage | undefined => sidebar.state.messages.find((message) => message.id === id);

    sidebar.on("review", async ({ id, path }) => {
        const message = find(id);
        const content = message && proposedContent(message.text).get(path);
        const uri = content !== undefined ? workspaceUri(path) : null;
        if (content === undefined || !uri) return;
        const before = (await current(uri))?.getText() ?? "";
        await showDiff(`${id}/${path}`, before, content, vscode.l10n.t("{0} (proposed)", path));
    });

    sidebar.on("decide", async ({ id, path, accept }) => {
        const message = find(id);
        if (!message?.files) return;
        const chosen = message.files.filter((file) => file.status === "pending" && (path === null || file.path === path));
        if (!accept) {
            for (const file of chosen) file.status = "rejected";
        } else {
            const contents = proposedContent(message.text);
            const edit = new vscode.WorkspaceEdit();
            const staged: ProposedFile[] = [];
            for (const file of chosen) {
                const content = contents.get(file.path);
                if (content !== undefined && (await stage(edit, file, content))) staged.push(file);
                else file.status = "refused";
            }
            // One edit for all of them, so one undo takes them all back.
            const applied = staged.length > 0 && (await vscode.workspace.applyEdit(edit));
            for (const file of staged) file.status = applied ? "accepted" : "refused";
            if (chosen.some((file) => file.status === "refused"))
                void vscode.window.showWarningMessage(
                    vscode.l10n.t("Some files changed since they were proposed, so they were left alone. Ask again for a fresh change.")
                );
        }
        await save();
        sidebar.push();
    });
}
