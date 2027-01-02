/**
 * The status bar: which Polaris, which model, and how many sessions wait for
 * the person. A session that comes to need them, or ends, is said once.
 */

import * as vscode from "vscode";
import type { Session } from "@polaris/sdk";
import type { Sidebar } from "../view/provider";
import type { Accounts } from "../auth/accounts";
import { groupOf, listSessions } from "../code/sessions";

const EVERY_MS = 30_000;

export interface Notice {
    readonly id: string;
    readonly title: string;
    readonly kind: "needsYou" | "done";
}

/**
 * What changed since the last look. The first look only learns; `said` holds
 * what was announced, and forgets a session once it is working again.
 */
export function transitions(seen: Map<string, string>, said: Set<string>, sessions: readonly Session[], first: boolean): Notice[] {
    const out: Notice[] = [];
    for (const session of sessions) {
        const group = groupOf(session.state);
        const before = seen.get(session.id);
        seen.set(session.id, group);
        if (group === "working") {
            said.delete(`${session.id}:needsYou`);
            said.delete(`${session.id}:done`);
            continue;
        }
        const key = `${session.id}:${group}`;
        if (first || before === group || said.has(key)) {
            if (first) said.add(key);
            continue;
        }
        // One never seen that is already over happened before anyone was looking.
        if (before === undefined && group === "done") continue;
        said.add(key);
        out.push({ id: session.id, title: session.title, kind: group });
    }
    return out;
}

export function registerStatus(context: vscode.ExtensionContext, accounts: Accounts, sidebar: Sidebar): void {
    const item = (priority: number, command: string) => {
        const created = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priority);
        created.command = command;
        context.subscriptions.push(created);
        return created;
    };
    const instance = item(83, "polaris.switchInstance");
    const model = item(82, "polaris.pickModel");
    const waiting = item(81, "polaris.showSessions");

    let seen = new Map<string, string>();
    let said = new Set<string>();
    let first = true;
    let watched = "";
    let timer: ReturnType<typeof setTimeout> | undefined;

    const drawModel = (): void => {
        const chosen = sidebar.state.models.find((entry) => entry.id === sidebar.state.model);
        model.text = `$(hubot) ${chosen?.name ?? sidebar.state.model}`;
        model.tooltip = vscode.l10n.t("Model for chat, commit messages and completions");
    };

    const look = async (): Promise<void> => {
        clearTimeout(timer);
        const active = accounts.active();
        if ((active?.origin ?? "") !== watched) {
            watched = active?.origin ?? "";
            seen = new Map();
            said = new Set();
            first = true;
        }
        if (!active) {
            for (const entry of [instance, model, waiting]) entry.hide();
            return;
        }
        instance.text = `$(plug) ${new URL(active.origin).host}`;
        instance.tooltip = vscode.l10n.t("Signed in as {0}. Select to switch.", active.email);
        instance.show();
        drawModel();
        model.show();
        let next = EVERY_MS;
        try {
            const client = await accounts.client();
            if (client) {
                const sessions = await listSessions(client);
                const count = sessions.filter((session) => groupOf(session.state) === "needsYou").length;
                waiting.text = `$(bell) ${count}`;
                waiting.tooltip = vscode.l10n.t("{0} sessions need you", count);
                waiting.accessibilityInformation = { label: waiting.tooltip };
                if (count > 0) waiting.show();
                else waiting.hide();
                for (const notice of transitions(seen, said, sessions, first)) void announce(notice);
                first = false;
            }
        } catch {
            // Unreachable or not allowed: ask less often, and say nothing here.
            waiting.hide();
            next = EVERY_MS * 4;
        }
        timer = setTimeout(() => void look(), next);
    };

    const announce = async (notice: Notice): Promise<void> => {
        const open = vscode.l10n.t("Open");
        const picked = await vscode.window.showInformationMessage(
            notice.kind === "needsYou"
                ? vscode.l10n.t("{0} needs you.", notice.title)
                : vscode.l10n.t("{0} is done.", notice.title),
            open
        );
        if (picked !== open) return;
        await sidebar.reveal("code");
        await sidebar.handle({ type: "openSession", id: notice.id });
    };

    context.subscriptions.push(
        vscode.commands.registerCommand("polaris.showSessions", async () => {
            await sidebar.reveal("code");
            await sidebar.handle({ type: "back" });
        }),
        vscode.commands.registerCommand("polaris.pickModel", async () => {
            const picked = await vscode.window.showQuickPick(
                sidebar.state.models.map((entry) => ({ label: entry.name, id: entry.id })),
                { title: vscode.l10n.t("Model") }
            );
            if (!picked) return;
            await sidebar.handle({ type: "model", id: picked.id });
            drawModel();
        }),
        accounts.onDidChange(() => void look()),
        { dispose: () => clearTimeout(timer) }
    );
    sidebar.on("model", () => drawModel());
    sidebar.on("ready", () => drawModel());
    void look();
}
