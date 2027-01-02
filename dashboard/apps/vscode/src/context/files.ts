/**
 * Which workspace files may be read for the model. Anything git ignores and
 * anything that holds secrets by its name is sent only when the person picked
 * that file themselves.
 */

import * as vscode from "vscode";
import { spawn } from "node:child_process";

const SECRET = /(^|\/)(\.env(\..*)?|[^/]*\.env|[^/]*\.(pem|key|pfx|p12)|id_(rsa|ed25519|ecdsa)|\.npmrc|\.netrc)$/i;

export function isSecretPath(path: string): boolean {
    return SECRET.test(path.replaceAll("\\", "/"));
}

/** Which of these paths (relative to `root`) git ignores. None outside a repository. */
export function gitIgnored(root: string, paths: readonly string[]): Promise<Set<string>> {
    if (paths.length === 0) return Promise.resolve(new Set());
    // Git runs what a repository's own settings name, so not in an untrusted
    // folder: there every file counts as ignored and nothing is sent unasked.
    if (!vscode.workspace.isTrusted) return Promise.resolve(new Set(paths));
    return new Promise((resolve) => {
        // `--no-index` also answers for a file that was committed before it was ignored.
        const child = spawn("git", ["-c", "core.fsmonitor=false", "check-ignore", "--no-index", "--stdin", "-z"], { windowsHide: true, cwd: root, stdio: ["pipe", "pipe", "ignore"] });
        let out = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
        child.on("error", () => resolve(new Set()));
        child.on("close", () => resolve(new Set(out.split("\0").filter(Boolean))));
        child.stdin.on("error", () => {});
        child.stdin.end(`${paths.join("\0")}\0`);
    });
}

/** The paths that may be sent without being picked: neither secret nor ignored. */
export async function shareable(uris: readonly vscode.Uri[]): Promise<vscode.Uri[]> {
    const byRoot = new Map<string, { uri: vscode.Uri; path: string }[]>();
    for (const uri of uris) {
        const folder = vscode.workspace.getWorkspaceFolder(uri);
        if (!folder || isSecretPath(uri.path)) continue;
        const root = folder.uri.fsPath;
        const path = uri.path.slice(folder.uri.path.replace(/\/$/, "").length + 1);
        byRoot.set(root, [...(byRoot.get(root) ?? []), { uri, path }]);
    }
    const out: vscode.Uri[] = [];
    for (const [root, entries] of byRoot) {
        const ignored = await gitIgnored(
            root,
            entries.map((entry) => entry.path)
        );
        out.push(...entries.filter((entry) => !ignored.has(entry.path)).map((entry) => entry.uri));
    }
    return out;
}

/** Whether one file is ignored or secret, so the person is asked before it goes. */
export async function isPrivate(uri: vscode.Uri): Promise<boolean> {
    if (isSecretPath(uri.path)) return true;
    return vscode.workspace.getWorkspaceFolder(uri) !== undefined && (await shareable([uri])).length === 0;
}

/**
 * A path a model or the page named, as a file inside the workspace; null for
 * one that is absolute, climbs out, or reaches into `.git`.
 */
export function workspaceUri(path: string): vscode.Uri | null {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const parts = path.replaceAll("\\", "/").replace(/^(\.\/)+/, "").split("/");
    if (folders.length === 0 || parts.some((part) => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git"))
        return null;
    if (/^[a-z]:$/i.test(parts[0]!)) return null;
    // With several folders open, a relative path starts with the folder's name.
    const named = folders.length > 1 ? folders.find((folder) => folder.name === parts[0]) : undefined;
    return vscode.Uri.joinPath((named ?? folders[0]!).uri, ...(named ? parts.slice(1) : parts));
}
