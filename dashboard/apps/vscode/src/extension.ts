/** Polaris in the editor: Polar's chat and agent sessions. */

import * as vscode from "vscode";
import { Accounts } from "./auth/accounts";
import { registerAuth } from "./auth/commands";

export function activate(context: vscode.ExtensionContext): void {
    const accounts = new Accounts(context);
    registerAuth(context, accounts);
}

export function deactivate(): void {}
