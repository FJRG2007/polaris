/** The little of the built-in Git extension's API that is used. */

import * as vscode from "vscode";

export interface GitRepository {
    readonly rootUri: vscode.Uri;
    readonly inputBox: { value: string };
    readonly state: {
        readonly HEAD?: { readonly name?: string; readonly upstream?: { readonly name: string } };
        readonly remotes: readonly { readonly name: string; readonly fetchUrl?: string; readonly pushUrl?: string }[];
    };
    diff(cached?: boolean): Promise<string>;
}

export async function gitRepositories(): Promise<GitRepository[]> {
    const extension = vscode.extensions.getExtension<{ getAPI(version: 1): { repositories: GitRepository[] } }>("vscode.git");
    if (!extension) return [];
    const exports = extension.isActive ? extension.exports : await extension.activate();
    return exports.getAPI(1).repositories;
}

/** The repository the open file is in, else the first one. */
export async function currentRepository(): Promise<GitRepository | undefined> {
    const all = await gitRepositories();
    const file = vscode.window.activeTextEditor?.document.uri.fsPath;
    return (
        all
            .filter((repo) => file?.startsWith(repo.rootUri.fsPath))
            .sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)[0] ?? all[0]
    );
}

/** "owner/name" from a remote's address, or empty when it names none. */
export function repoFullName(remote: string): string {
    let path = /^[\w.-]+@[^:]+:(.+)$/.exec(remote)?.[1] ?? "";
    if (!path)
        try {
            path = new URL(remote).pathname;
        } catch {
            return "";
        }
    const parts = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "").split("/");
    return parts.length === 2 && parts.every(Boolean) ? parts.join("/") : "";
}
