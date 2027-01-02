/**
 * What a session changed, against the point its branch left the repository's,
 * read from its machine with the same calls a script uses. A path reaches the
 * machine's shell only as a variable, never as part of the command.
 */

import * as vscode from "vscode";
import * as sdk from "@polaris/sdk";
import { showDiff } from "./virtual";
import { PolarisError } from "../api/errors";
import { sessionPath } from "../code/sessions";
import type { Sidebar } from "../view/provider";
import type { Accounts } from "../auth/accounts";
import type { PolarisClient } from "../api/client";

const BASE =
    "base=$(git merge-base HEAD origin/HEAD 2>/dev/null || git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD origin/master 2>/dev/null || git rev-parse HEAD)";
export const LIST_COMMAND = `${BASE} && echo "$base" && git -c core.quotepath=off diff --name-status --no-renames "$base" && git -c core.quotepath=off ls-files --others --exclude-standard | sed 's/^/A\t/'`;
export const SHOW_COMMAND = 'git show "$POLARIS_BASE:$POLARIS_FILE"';
const FILE_CHARS = 1_000_000;

export function readChanges(output: string): { base: string; files: { status: string; path: string }[] } {
    const [base = "", ...lines] = output.split("\n");
    const files = lines
        .map((line) => /^([A-Z])\t(.+)$/.exec(line))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => ({ status: match[1]!, path: match[2]! }));
    return { base: base.trim(), files: files.slice(0, 500) };
}

async function run(client: PolarisClient, id: string, command: string, env: Record<string, string> = {}): Promise<sdk.ExecResult> {
    let last = await client.json(sdk.execResultSchema, "POST", sessionPath(id, "/exec"), {
        body: { command, env, timeoutSeconds: 60, waitSeconds: 30 }
    });
    let stdout = last.stdout;
    // Bounded both ways: a command that neither ends nor stops writing is left.
    for (let round = 0; round < 20 && (last.running || last.more) && stdout.length < FILE_CHARS; round += 1) {
        last = await client.json(
            sdk.execResultSchema,
            "GET",
            `${sessionPath(id, `/exec/${encodeURIComponent(last.id)}`)}?stdout=${last.stdoutOffset}&stderr=${last.stderrOffset}&waitSeconds=${last.more ? 0 : 10}`
        );
        stdout += last.stdout;
    }
    return { ...last, stdout };
}

export function registerSessionChanges(accounts: Accounts, sidebar: Sidebar): void {
    let base = { session: "", commit: "" };
    const client = async (): Promise<PolarisClient> => {
        const found = await accounts.client();
        if (!found) throw new PolarisError("signedOut", vscode.l10n.t("Sign in to Polaris first."));
        return found;
    };

    sidebar.on("changes", async () => {
        const open = sidebar.state.open;
        if (!open) return;
        const result = await run(await client(), open.id, LIST_COMMAND);
        if (result.exitCode !== 0)
            throw new PolarisError("refused", vscode.l10n.t("This session has no repository to compare, or its machine is not running."));
        const read = readChanges(result.stdout);
        base = { session: open.id, commit: read.base };
        open.changes = read.files;
        sidebar.push();
    });

    sidebar.on("diff", async ({ path }) => {
        const open = sidebar.state.open;
        // Only a file of the list just read, never a path of the page's own.
        const file = open?.changes?.find((entry) => entry.path === path);
        if (!open || !file || base.session !== open.id) return;
        const api = await client();
        const before =
            file.status === "A"
                ? ""
                : (await run(api, open.id, SHOW_COMMAND, { POLARIS_BASE: base.commit, POLARIS_FILE: path })).stdout;
        const after =
            file.status === "D"
                ? ""
                : await (await api.request("GET", `${sessionPath(open.id, "/files/content")}?path=${encodeURIComponent(path)}`)).text();
        await showDiff(`${open.id}/${path}`, before, after.slice(0, FILE_CHARS), `${path} (${open.title})`);
    });
}
