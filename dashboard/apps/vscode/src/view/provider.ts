/**
 * The sidebar: one state the features write into, and one handler per message
 * the page can send. A handler that fails leaves a sentence on the page, never
 * a blank panel.
 */

import * as vscode from "vscode";
import { viewHtml } from "./html";
import { viewStrings } from "./strings";
import { describeError } from "../api/errors";
import { emptyState, fromView, type FromView, type ToView, type ViewState } from "./protocol";

type Handlers = { [K in FromView["type"]]?: (message: Extract<FromView, { type: K }>) => unknown };

export class Sidebar implements vscode.WebviewViewProvider {
    readonly state: ViewState = emptyState();
    private view: vscode.WebviewView | undefined;
    private readonly handlers: Handlers = {};

    constructor(private readonly extensionUri: vscode.Uri) {
        this.on("tab", ({ tab }) => {
            this.state.tab = tab;
            this.state.notice = "";
            this.push();
        });
        this.on("ready", () => this.push());
        this.on("signIn", () => vscode.commands.executeCommand("polaris.signIn"));
    }

    /** Several features may follow one message; they run in the order added. */
    on<K extends FromView["type"]>(type: K, handler: (message: Extract<FromView, { type: K }>) => unknown): void {
        const before = this.handlers[type] as ((message: Extract<FromView, { type: K }>) => unknown) | undefined;
        (this.handlers as Record<string, unknown>)[type] = before
            ? async (message: Extract<FromView, { type: K }>) => {
                  await before(message);
                  await handler(message);
              }
            : handler;
    }

    async handle(raw: unknown): Promise<void> {
        const message = fromView.safeParse(raw);
        if (!message.success) return;
        const handler = this.handlers[message.data.type] as ((value: FromView) => unknown) | undefined;
        try {
            await handler?.(message.data);
        } catch (caught) {
            this.state.notice = describeError(caught);
            this.state.busy = false;
            this.push();
        }
    }

    post(message: ToView): void {
        void this.view?.webview.postMessage(message);
    }

    push(): void {
        this.post({ type: "state", state: this.state });
    }

    async reveal(tab: ViewState["tab"]): Promise<void> {
        this.state.tab = tab;
        await vscode.commands.executeCommand("polaris.sidebar.focus");
        this.push();
    }

    get visible(): boolean {
        return this.view?.visible ?? false;
    }

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        const uri = (...parts: string[]) => view.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...parts)).toString();
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist"), vscode.Uri.joinPath(this.extensionUri, "media")]
        };
        view.webview.onDidReceiveMessage((message) => void this.handle(message));
        view.webview.html = viewHtml({
            cspSource: view.webview.cspSource,
            script: uri("dist", "webview.js"),
            style: uri("media", "view.css"),
            language: vscode.env.language,
            strings: viewStrings()
        });
        view.onDidDispose(() => (this.view = undefined));
    }
}
