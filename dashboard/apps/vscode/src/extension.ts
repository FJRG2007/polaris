/** Polaris in the editor: Polar's chat and agent sessions. */

import * as vscode from "vscode";
import { Chat } from "./chat/chat";
import { Sidebar } from "./view/provider";
import { Accounts } from "./auth/accounts";
import { registerAuth } from "./auth/commands";
import { CodeSessions } from "./code/sessions";

export function activate(context: vscode.ExtensionContext): void {
    const accounts = new Accounts(context);
    registerAuth(context, accounts);

    const sidebar = new Sidebar(context.extensionUri);
    const chat = new Chat(context, accounts, sidebar);
    const sessions = new CodeSessions(accounts, sidebar);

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
        sidebar.push();
        await chat.loadModels();
    };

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
