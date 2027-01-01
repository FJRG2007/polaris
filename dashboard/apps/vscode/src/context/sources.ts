/** The commands and pickers that attach something to the next message. */

import * as vscode from "vscode";
import type { Chips } from "./chips";
import type { Chat } from "../chat/chat";
import { currentRepository } from "../git";
import type { Sidebar } from "../view/provider";
import { isPrivate, isSecretPath, shareable, workspaceUri } from "./files";

const relative = (uri: vscode.Uri): string => vscode.workspace.asRelativePath(uri);

/** Ask before a secret or ignored file the person did not name outright goes. */
async function mayAttach(uri: vscode.Uri): Promise<boolean> {
    if (!(await isPrivate(uri))) return true;
    const send = vscode.l10n.t("Attach it");
    const picked = await vscode.window.showWarningMessage(
        vscode.l10n.t("{0} is ignored by git or holds secrets. Attaching it sends its content to the model.", relative(uri)),
        { modal: true },
        send
    );
    return picked === send;
}

export function registerContext(context: vscode.ExtensionContext, sidebar: Sidebar, chips: Chips, chat: Chat): void {
    const addFile = async (uri: vscode.Uri): Promise<void> => {
        const document = await vscode.workspace.openTextDocument(uri);
        chips.add({ source: "file", label: relative(uri), text: document.getText() });
    };

    /** The selection, or the whole file when nothing is selected. */
    const addSelection = async (uri?: vscode.Uri, range?: vscode.Range): Promise<boolean> => {
        const editor = vscode.window.activeTextEditor;
        const document = uri ? await vscode.workspace.openTextDocument(uri) : editor?.document;
        if (!document) return false;
        const chosen = range ?? (editor?.document === document && !editor.selection.isEmpty ? editor.selection : undefined);
        if (!chosen) {
            if (!(await mayAttach(document.uri))) return false;
            chips.add({ source: "file", label: relative(document.uri), text: document.getText() });
            return true;
        }
        const lines = document.validateRange(new vscode.Range(chosen.start.line, 0, chosen.end.line, Number.MAX_SAFE_INTEGER));
        chips.add({
            source: "selection",
            label: `${relative(document.uri)}:${lines.start.line + 1}-${lines.end.line + 1}`,
            text: document.getText(lines)
        });
        return true;
    };

    const addProblems = async (): Promise<void> => {
        const all = vscode.languages.getDiagnostics().filter(([, found]) => found.length > 0);
        const allowed = new Set((await shareable(all.map(([uri]) => uri))).map(String));
        const lines = all
            .filter(([uri]) => allowed.has(String(uri)))
            .flatMap(([uri, found]) =>
                found
                    .filter((problem) => problem.severity <= vscode.DiagnosticSeverity.Warning)
                    .map((problem) => `${relative(uri)}:${problem.range.start.line + 1}: ${problem.message}`)
            );
        if (lines.length === 0) void vscode.window.showInformationMessage(vscode.l10n.t("No problems to attach."));
        else chips.add({ source: "problems", label: vscode.l10n.t("Problems ({0})", lines.length), text: lines.join("\n") });
    };

    const addDiff = async (): Promise<void> => {
        const repository = await currentRepository();
        const diff = repository ? await shareableDiff((cached) => repository.diff(cached), repository.rootUri) : "";
        if (!diff) void vscode.window.showInformationMessage(vscode.l10n.t("No changes to attach."));
        else chips.add({ source: "diff", label: vscode.l10n.t("Git changes"), text: diff });
    };

    const addTerminal = async (): Promise<void> => {
        // The editor has no reader for a terminal's selection: copy it, then
        // put back what was on the clipboard.
        const kept = await vscode.env.clipboard.readText();
        await vscode.env.clipboard.writeText("");
        await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
        const text = await vscode.env.clipboard.readText();
        await vscode.env.clipboard.writeText(kept);
        if (!text) void vscode.window.showInformationMessage(vscode.l10n.t("Select text in the terminal first."));
        else chips.add({ source: "terminal", label: vscode.l10n.t("Terminal selection"), text });
    };

    const choose = async (): Promise<void> => {
        const options = [
            { label: vscode.l10n.t("Selection or current file"), run: () => addSelection() },
            { label: vscode.l10n.t("A file in the workspace"), run: pickFile },
            { label: vscode.l10n.t("Problems"), run: addProblems },
            { label: vscode.l10n.t("Git changes"), run: addDiff },
            { label: vscode.l10n.t("Terminal selection"), run: addTerminal }
        ];
        const picked = await vscode.window.showQuickPick(options, { title: vscode.l10n.t("Add context") });
        await picked?.run();
    };
    const pickFile = async (): Promise<void> => {
        const picked = await vscode.window.showOpenDialog({
            canSelectMany: true,
            defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri
        });
        for (const uri of picked ?? []) await addFile(uri);
    };

    sidebar.on("addContext", choose);
    sidebar.on("complete", async ({ query }) => {
        const safe = query.replace(/[*?{}[\]]/g, "");
        const found = await vscode.workspace.findFiles(`**/*${safe}*`, "**/{node_modules,.git,dist,build,.next}/**", 100);
        const files = (await shareable(found)).map(relative).sort((a, b) => a.length - b.length);
        sidebar.post({ type: "files", files: files.slice(0, 20) });
    });
    sidebar.on("pick", async ({ path }) => {
        const uri = workspaceUri(path);
        if (uri) await addFile(uri);
    });
    sidebar.on("drop", async ({ uris }) => {
        for (const value of uris) await addFile(vscode.Uri.parse(value, true));
    });

    const ask = async (question: string | null, uri?: vscode.Uri, range?: vscode.Range): Promise<void> => {
        await sidebar.reveal("chat");
        if (!(await addSelection(uri, range))) return;
        if (question) await chat.send(question);
    };
    const command = (id: string, run: (...args: never[]) => unknown) =>
        context.subscriptions.push(vscode.commands.registerCommand(`polaris.${id}`, run));

    command("explain", () => ask(vscode.l10n.t("Explain this code.")));
    command("fix", (uri?: vscode.Uri, range?: vscode.Range, problem?: string) =>
        ask(problem ? vscode.l10n.t("Fix this problem: {0}", problem) : vscode.l10n.t("Find and fix what is wrong in this code."), uri, range)
    );
    command("improve", () => ask(vscode.l10n.t("Improve this code.")));
    command("writeTests", () => ask(vscode.l10n.t("Write tests for this code.")));
    command("ask", () => ask(null));
    command("addSelection", async () => (await sidebar.reveal("chat"), addSelection()));
    command("addFile", async (uri?: vscode.Uri) => {
        const target = uri ?? vscode.window.activeTextEditor?.document.uri;
        if (!target) return;
        await sidebar.reveal("chat");
        await addFile(target);
    });
    command("addProblems", async () => (await sidebar.reveal("chat"), addProblems()));
    command("addDiff", async () => (await sidebar.reveal("chat"), addDiff()));
    command("addTerminal", async () => (await sidebar.reveal("chat"), addTerminal()));

    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            { scheme: "file" },
            {
                provideCodeActions: (document, _range, actions) =>
                    actions.diagnostics.slice(0, 3).map((problem) => {
                        const action = new vscode.CodeAction(vscode.l10n.t("Fix with Polar"), vscode.CodeActionKind.QuickFix);
                        // A few lines around the problem, so the fix has something to read.
                        const around = document.validateRange(
                            new vscode.Range(Math.max(0, problem.range.start.line - 10), 0, problem.range.end.line + 10, 0)
                        );
                        action.command = { command: "polaris.fix", title: action.title, arguments: [document.uri, around, problem.message] };
                        action.diagnostics = [problem];
                        return action;
                    })
            },
            { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
        )
    );
}

/** A repository's changes without the files that are never sent on their own. */
export async function shareableDiff(
    diff: (cached: boolean) => Promise<string>,
    root: vscode.Uri,
    which: "all" | "staged" = "all"
): Promise<string> {
    const parts = which === "staged" ? [await diff(true)] : [await diff(true), await diff(false)];
    const blocks = parts.join("\n").split(/^(?=diff --git )/m).filter((block) => block.startsWith("diff --git "));
    const pathsOf = (block: string): string[] => {
        const header = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/m.exec(block);
        return header ? [header[1]!, header[2]!] : [];
    };
    const named = blocks.flatMap(pathsOf);
    const allowed = new Set(
        (await shareable(named.map((path) => vscode.Uri.joinPath(root, path)))).map((uri) => uri.path)
    );
    return blocks
        .filter((block) => {
            const paths = pathsOf(block);
            // A header that cannot be read is left out rather than guessed at.
            return paths.length > 0 && paths.every((path) => !isSecretPath(path) && allowed.has(vscode.Uri.joinPath(root, path).path));
        })
        .join("");
}
