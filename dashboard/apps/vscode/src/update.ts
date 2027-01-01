/** Offer the newer extension the instance serves, and install it. */

import { z } from "zod";
import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { describeError, PolarisError } from "./api/errors";
import type { Accounts } from "./auth/accounts";

const about = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const EVERY_MS = 6 * 3600 * 1000;

export function isNewer(served: string, installed: string): boolean {
    const [a, b] = [served, installed].map((version) => version.split(".").map(Number));
    for (let part = 0; part < 3; part += 1) if (a![part] !== b![part]) return (a![part] ?? 0) > (b![part] ?? 0);
    return false;
}

export function registerUpdate(context: vscode.ExtensionContext, accounts: Accounts): void {
    const installed = String(context.extension.packageJSON.version);
    let offered = "";

    const check = async (asked: boolean): Promise<void> => {
        const client = await accounts.client();
        if (!client) return;
        const served = await client.json(about, "GET", "/api/vscode/extension/version", { signal: AbortSignal.timeout(20_000) });
        if (!isNewer(served.version, installed)) {
            if (asked) void vscode.window.showInformationMessage(vscode.l10n.t("Polaris is up to date ({0}).", installed));
            return;
        }
        if (!asked && offered === served.version) return;
        offered = served.version;
        const install = vscode.l10n.t("Install");
        const picked = await vscode.window.showInformationMessage(
            vscode.l10n.t("Polaris {0} is available.", served.version),
            install
        );
        if (picked !== install) return;
        const response = await client.request("GET", "/api/vscode/extension");
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (createHash("sha256").update(bytes).digest("hex") !== served.sha256)
            throw new PolarisError("server", vscode.l10n.t("The download did not match its digest, so it was not installed. Try again."));
        await vscode.workspace.fs.createDirectory(context.globalStorageUri);
        const file = vscode.Uri.joinPath(context.globalStorageUri, "polaris.vsix");
        await vscode.workspace.fs.writeFile(file, bytes);
        await vscode.commands.executeCommand("workbench.extensions.installExtension", file);
        const reload = vscode.l10n.t("Reload");
        if ((await vscode.window.showInformationMessage(vscode.l10n.t("Installed. Reload to use it."), reload)) === reload)
            await vscode.commands.executeCommand("workbench.action.reloadWindow");
    };

    // A check nobody asked for stays quiet: an older Polaris has no route.
    const quietly = () => void check(false).catch(() => {});
    const timer = setInterval(quietly, EVERY_MS);
    context.subscriptions.push(
        vscode.commands.registerCommand("polaris.checkUpdate", () =>
            check(true).catch((caught) => vscode.window.showErrorMessage(describeError(caught)))
        ),
        accounts.onDidChange(quietly),
        { dispose: () => clearInterval(timer) }
    );
    quietly();
}
