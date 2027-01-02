/** Sign in, sign out and switch instance, as commands and as a link. */

import * as os from "node:os";
import * as vscode from "vscode";
import { signIn } from "./sign-in";
import * as fs from "node:fs/promises";
import type { Accounts } from "./accounts";
import { describeError } from "../api/errors";
import { parseAddress, type AddressProblem } from "./address";

function problemSentence(problem: AddressProblem): string {
    if (problem === "empty") return vscode.l10n.t("Type the address of your Polaris.");
    if (problem === "credentials") return vscode.l10n.t("Leave the user name and password out of the address.");
    if (problem === "insecure")
        return vscode.l10n.t("Use https. Over plain http your key would cross the internet unencrypted; http is only allowed for this computer and private network addresses.");
    return vscode.l10n.t("That is not a web address.");
}

/** The address written into the copy a Polaris serves, if this is one. */
async function servedFrom(context: vscode.ExtensionContext): Promise<string> {
    try {
        const text = await fs.readFile(vscode.Uri.joinPath(context.extensionUri, "instance.json").fsPath, "utf8");
        const address = parseAddress(String((JSON.parse(text) as { url?: unknown }).url ?? ""));
        return address.ok ? address.origin : "";
    } catch {
        return "";
    }
}

export function registerAuth(context: vscode.ExtensionContext, accounts: Accounts): void {
    const connect = async (prefill?: string): Promise<void> => {
        const typed = await vscode.window.showInputBox({
            title: vscode.l10n.t("Sign in to Polaris"),
            prompt: vscode.l10n.t("The address you open Polaris at"),
            placeHolder: "https://polaris.example.com",
            value: prefill || (await servedFrom(context)),
            ignoreFocusOut: true,
            validateInput: (value) => {
                const address = parseAddress(value);
                return address.ok ? undefined : problemSentence(address.problem);
            }
        });
        if (typed === undefined) return;
        const address = parseAddress(typed);
        if (!address.ok) return;
        try {
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, cancellable: true, title: vscode.l10n.t("Sign in to Polaris") },
                async (progress, cancel) => {
                    const abort = new AbortController();
                    cancel.onCancellationRequested(() => abort.abort());
                    const done = await signIn(
                        address.origin,
                        { name: os.hostname(), version: String(context.extension.packageJSON.version) },
                        {
                            open: (url, code) => {
                                progress.report({ message: vscode.l10n.t("Approve code {0} in your browser.", code) });
                                void vscode.env.openExternal(vscode.Uri.parse(url));
                            },
                            wait: (ms) =>
                                new Promise((resolve) => {
                                    const timer = setTimeout(resolve, ms);
                                    abort.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
                                })
                        },
                        abort.signal
                    );
                    await accounts.add({ origin: address.origin, name: done.name, email: done.email }, done.token);
                }
            );
        } catch (caught) {
            if (!(caught instanceof Error && caught.name === "AbortError")) void vscode.window.showErrorMessage(describeError(caught));
        }
    };

    context.subscriptions.push(
        vscode.commands.registerCommand("polaris.signIn", () => connect()),
        vscode.commands.registerCommand("polaris.signOut", async () => {
            const instance = accounts.active();
            if (!instance) return;
            const revoked = await accounts.signOut();
            if (!revoked)
                void vscode.window.showWarningMessage(
                    vscode.l10n.t("Signed out here, but {0} could not be told. Remove this computer there, under Account, Sessions.", instance.origin)
                );
        }),
        vscode.commands.registerCommand("polaris.switchInstance", async () => {
            const current = accounts.active()?.origin;
            const add = { label: `$(add) ${vscode.l10n.t("Sign in to another Polaris")}`, origin: "" };
            const picked = await vscode.window.showQuickPick(
                [
                    ...accounts.list().map((entry) => ({
                        label: entry.origin,
                        description: entry.email,
                        detail: entry.origin === current ? vscode.l10n.t("In use") : undefined,
                        origin: entry.origin
                    })),
                    add
                ],
                { title: vscode.l10n.t("Switch Polaris") }
            );
            if (!picked) return;
            if (picked.origin) await accounts.use(picked.origin);
            else await connect();
        }),
        // `vscode://polaris.vscode/connect?url=...`, the button on the instance's
        // own page. The address is only prefilled: the person still confirms it.
        vscode.window.registerUriHandler({
            handleUri: (uri) => {
                if (uri.path !== "/connect") return;
                const address = parseAddress(new URLSearchParams(uri.query).get("url") ?? "");
                if (address.ok) void connect(address.origin);
            }
        })
    );
}
