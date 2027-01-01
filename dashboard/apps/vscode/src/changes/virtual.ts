/** Read-only texts for the two sides of a diff that are not files. */

import * as vscode from "vscode";

const SCHEME = "polaris-diff";
const KEPT = 200;
const texts = new Map<string, string>();

export function registerVirtualDocuments(): vscode.Disposable {
    return vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
        provideTextDocumentContent: (uri) => texts.get(uri.toString()) ?? ""
    });
}

function side(key: string, name: "before" | "after", text: string): vscode.Uri {
    // The path keeps the file's own name, so the diff is colored as its language.
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${key}`, query: `${name}:${Date.now()}` });
    texts.set(uri.toString(), text);
    while (texts.size > KEPT) texts.delete(texts.keys().next().value!);
    return uri;
}

export async function showDiff(key: string, before: string, after: string, title: string): Promise<void> {
    await vscode.commands.executeCommand("vscode.diff", side(key, "before", before), side(key, "after", after), title, {
        preview: true
    });
}
