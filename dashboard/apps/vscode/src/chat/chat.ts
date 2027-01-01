/** The Chat tab: one conversation per workspace, kept in its state. */

import * as vscode from "vscode";
import { describeError } from "../api/errors";
import type { Sidebar } from "../view/provider";
import type { Accounts } from "../auth/accounts";
import type { ChatMessage } from "../view/protocol";
import { listModels, streamChat, type WireMessage } from "../api/gateway";

const HISTORY = "polaris.chat";
const MODEL = "polaris.model";
/** How much of a conversation is kept, and how much of it is sent. */
export const KEPT_MESSAGES = 100;
export const SENT_CHARS = 300_000;

/** The newest messages that fit the size sent, never starting on an answer. */
export function wireHistory(messages: readonly ChatMessage[], system: string, limit = SENT_CHARS): WireMessage[] {
    const out: WireMessage[] = [];
    let used = 0;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]!;
        if (message.error && !message.text) continue;
        const content = message.context ? `${message.context}\n\n${message.text}` : message.text;
        // The message being asked goes whatever its size; older ones while they fit.
        if (out.length > 0 && used + content.length > limit) break;
        used += content.length;
        out.unshift({ role: message.role, content });
    }
    while (out[0]?.role === "assistant") out.shift();
    return system ? [{ role: "system", content: system }, ...out] : out;
}

export interface ChatHooks {
    /** What is attached to the message about to be sent. */
    readonly attach: () => Promise<{ context: string; names: string[] }>;
    /** Told when an answer is complete. */
    readonly answered: (message: ChatMessage) => void | Promise<void>;
    readonly system: () => string;
}

export class Chat {
    private abort: AbortController | undefined;
    hooks: ChatHooks = { attach: async () => ({ context: "", names: [] }), answered: () => {}, system: () => "" };

    constructor(
        private readonly context: Pick<vscode.ExtensionContext, "workspaceState" | "globalState">,
        private readonly accounts: Accounts,
        private readonly sidebar: Sidebar
    ) {
        sidebar.state.messages = context.workspaceState.get<ChatMessage[]>(HISTORY, []);
        sidebar.state.model = context.globalState.get<string>(MODEL, "auto");
        sidebar.on("send", ({ text }) => this.send(text));
        sidebar.on("stop", () => this.stop());
        sidebar.on("retry", () => this.retry());
        sidebar.on("newChat", () => this.clear());
        sidebar.on("model", async ({ id }) => {
            sidebar.state.model = id;
            await context.globalState.update(MODEL, id);
            sidebar.push();
        });
        sidebar.on("copy", ({ text }) => vscode.env.clipboard.writeText(text));
        sidebar.on("insert", ({ text }) => this.insert(text));
        sidebar.on("open", async ({ text, lang }) => {
            const language = /^[a-z0-9+#-]+$/i.test(lang) ? lang : undefined;
            const known = language && (await vscode.languages.getLanguages()).includes(language);
            const document = await vscode.workspace.openTextDocument({ content: text, ...(known ? { language } : {}) });
            await vscode.window.showTextDocument(document);
        });
    }

    async loadModels(): Promise<void> {
        const client = await this.accounts.client();
        if (!client) return;
        try {
            this.sidebar.state.models = await listModels(client, AbortSignal.timeout(20_000));
            this.sidebar.state.notice = "";
        } catch (caught) {
            this.sidebar.state.notice = describeError(caught);
        }
        this.sidebar.push();
    }

    async save(): Promise<void> {
        await this.context.workspaceState.update(HISTORY, this.sidebar.state.messages.slice(-KEPT_MESSAGES));
    }

    async clear(): Promise<void> {
        this.stop();
        this.sidebar.state.messages = [];
        this.sidebar.state.notice = "";
        await this.save();
        this.sidebar.push();
    }

    stop(): void {
        this.abort?.abort();
    }

    async send(text: string): Promise<void> {
        const question = text.trim();
        if (!question || this.sidebar.state.streaming) return;
        const attached = await this.hooks.attach();
        this.sidebar.state.messages.push({
            id: crypto.randomUUID(),
            role: "user",
            text: question,
            ...(attached.context ? { context: attached.context, attached: attached.names } : {})
        });
        await this.answer();
    }

    async retry(): Promise<void> {
        if (this.sidebar.state.streaming) return;
        const messages = this.sidebar.state.messages;
        while (messages.at(-1)?.role === "assistant") messages.pop();
        if (messages.length > 0) await this.answer();
    }

    private async answer(): Promise<void> {
        const state = this.sidebar.state;
        const client = await this.accounts.client();
        const history = wireHistory(state.messages, this.hooks.system());
        const reply: ChatMessage = { id: crypto.randomUUID(), role: "assistant", text: "" };
        state.messages.push(reply);
        state.streaming = true;
        state.notice = "";
        this.sidebar.push();
        const abort = new AbortController();
        this.abort = abort;
        try {
            if (!client) reply.error = vscode.l10n.t("Sign in to Polaris first.");
            else
                for await (const piece of streamChat(client, state.model, history, abort.signal)) {
                    reply.text += piece;
                    this.sidebar.post({ type: "delta", id: reply.id, text: piece });
                }
        } catch (caught) {
            // Stopped by the person: what was written stays.
            if (!abort.signal.aborted) reply.error = describeError(caught);
        }
        state.streaming = false;
        this.abort = undefined;
        if (!reply.error && !abort.signal.aborted) await this.hooks.answered(reply);
        await this.save();
        this.sidebar.push();
    }

    private async insert(text: string): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            void vscode.window.showInformationMessage(vscode.l10n.t("Open a file to insert into."));
            return;
        }
        await editor.edit((edit) => edit.replace(editor.selection, text));
    }
}
