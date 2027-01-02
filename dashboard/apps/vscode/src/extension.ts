/** Polaris in the editor: Polar's chat and agent sessions. */

import * as vscode from "vscode";
import { registerUpdate } from "./update";
import { registerWriting } from "./features/writing";
import { registerStatus } from "./features/status";
import { Chat } from "./chat/chat";
import { registerVirtualDocuments } from "./changes/virtual";
import { registerSessionChanges } from "./changes/session-changes";
import { describeProposals, PROPOSAL_PROMPT, registerProposals } from "./changes/proposals";
import { Chips } from "./context/chips";
import { registerContext } from "./context/sources";
import { Sidebar } from "./view/provider";
import { Accounts } from "./auth/accounts";
import { registerAuth } from "./auth/commands";
import { CodeSessions } from "./code/sessions";

export function activate(context: vscode.ExtensionContext): void {
    const accounts = new Accounts(context);
    registerAuth(context, accounts);
    registerUpdate(context, accounts);
    registerWriting(context, accounts);

    const sidebar = new Sidebar(context.extensionUri);
    const chat = new Chat(context, accounts, sidebar);
    const sessions = new CodeSessions(accounts, sidebar);
    const chips = new Chips(sidebar, vscode.l10n.t("Cut to fit the size limit"));
    chat.hooks = {
        attach: async () => chips.take(),
        system: () => PROPOSAL_PROMPT,
        answered: async (message) => {
            message.files = await describeProposals(message.text);
        }
    };
    registerProposals(sidebar, () => chat.save());
    registerStatus(context, accounts, sidebar);
    registerSessionChanges(accounts, sidebar);
    context.subscriptions.push(registerVirtualDocuments());
    registerContext(context, sidebar, chips, chat);

    /** Draw for whoever is signed in now, dropping what belonged to another. */
    const refresh = async (): Promise<void> => {
        const instance = accounts.active();
        const changed = sidebar.state.instance !== (instance?.origin ?? "");
        sidebar.state.signedIn = instance !== undefined;
        sidebar.state.instance = instance?.origin ?? "";
        if (changed) {
            sessions.close();
            sidebar.state.sessions = null;
            sidebar.state.models = [];
        }
        if (accounts.lost) {
            sidebar.state.notice = vscode.l10n.t("Your sign-in to {0} is no longer valid. Sign in again.", accounts.lost);
            accounts.lost = "";
        }
        sidebar.push();
        await chat.loadModels();
    };

    sidebar.on("reload", async () => {
        sidebar.state.notice = "";
        await refresh();
        if (sidebar.state.signedIn && sidebar.state.tab === "code") await sessions.refresh();
    });

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider("polaris.sidebar", sidebar, {
            webviewOptions: { retainContextWhenHidden: true }
        }),
        accounts.onDidChange(() => void refresh()),
        { dispose: () => (chat.stop(), sessions.close()) }
    );
    void refresh();
}

export function deactivate(): void {}
