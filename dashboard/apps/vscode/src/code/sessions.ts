/**
 * The Code tab: the account's agent sessions, one of them followed live, and
 * what can be said to it. Everything goes through `/api/v1/sessions`.
 */

import * as vscode from "vscode";
import * as sdk from "@polaris/sdk";
import type { Sidebar } from "../view/provider";
import type { Accounts } from "../auth/accounts";
import type { PolarisClient } from "../api/client";
import { currentRepository, repoFullName } from "../git";
import { describeError, PolarisError } from "../api/errors";
import type { OpenSession, SessionRow, TranscriptItem } from "../view/protocol";

/** How much of a session's transcript the sidebar holds. */
export const KEPT_ITEMS = 300;
const BODY_CHARS = 4000;

export const sessionPath = (id: string, rest = ""): string => `/api/v1/sessions/${encodeURIComponent(id)}${rest}`;

export function groupOf(state: sdk.Session["state"]): SessionRow["group"] {
    if (state === "waiting") return "needsYou";
    return state === "idle" || sdk.isSessionOver(state) ? "done" : "working";
}

export function sessionRow(session: sdk.Session): SessionRow {
    return {
        id: session.id,
        title: session.title || session.repo || session.agent,
        where: [session.repo, session.branch].filter(Boolean).join(" - "),
        group: groupOf(session.state),
        state: session.state
    };
}

export function transcriptItem(type: string, data: unknown): TranscriptItem | null {
    if (type === "message") {
        const message = sdk.messageFrameSchema.safeParse(data);
        if (!message.success) return null;
        const { id, role, kind, subject, body } = message.data;
        const who = kind.startsWith("tool") ? "tool" : role;
        return { id, who, label: subject, body: body.slice(0, BODY_CHARS) };
    }
    if (type === "event") {
        const event = sdk.eventFrameSchema.safeParse(data);
        if (!event.success) return null;
        const { id, kind, detail, subject } = event.data;
        return { id, who: "system", label: subject || kind, body: detail.slice(0, BODY_CHARS) };
    }
    return null;
}

export async function listSessions(client: PolarisClient): Promise<sdk.Session[]> {
    return (await client.json(sdk.sessionListSchema, "GET", "/api/v1/sessions")).sessions;
}

const wait = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });

/**
 * Follow one session's stream until it ends or `signal` aborts, picking up
 * after the last frame whenever the connection drops.
 */
export async function follow(
    client: PolarisClient,
    id: string,
    onFrame: (type: string, data: unknown) => void,
    signal: AbortSignal
): Promise<void> {
    const reader: sdk.SseReader = { retry: null, lastId: null };
    let failures = 0;
    while (!signal.aborted) {
        try {
            const response = await client.request("GET", sessionPath(id, "/events"), {
                signal,
                headers: { accept: "text/event-stream", ...(reader.lastId ? { "last-event-id": reader.lastId } : {}) }
            });
            if (!response.body) return;
            for await (const frame of sdk.readSse(response.body, reader)) {
                failures = 0;
                let data: unknown;
                try {
                    data = JSON.parse(frame.data);
                } catch {
                    continue;
                }
                onFrame(frame.event, data);
                if (frame.event === "end") return;
            }
        } catch (caught) {
            if (signal.aborted) return;
            const transient = !(caught instanceof PolarisError) || caught.kind === "offline" || caught.kind === "server";
            if (!transient || ++failures > 5) throw caught;
        }
        await wait((reader.retry ?? 3000) * Math.max(failures, 1), signal);
    }
}

export class CodeSessions {
    private following: AbortController | undefined;

    constructor(
        private readonly accounts: Accounts,
        private readonly sidebar: Sidebar
    ) {
        sidebar.on("tab", ({ tab }) => (tab === "code" ? this.refresh() : undefined));
        sidebar.on("sessions", () => this.refresh());
        sidebar.on("openSession", ({ id }) => this.openSession(id));
        sidebar.on("back", () => {
            this.close();
            return this.refresh();
        });
        sidebar.on("start", ({ text }) => this.start(text));
        sidebar.on("say", ({ text }) => this.act("/prompt", { text }));
        sidebar.on("stopSession", () => this.stop());
        sidebar.on("answer", ({ requestId, choice, answers }) =>
            this.act("/permission", { requestId, choice, ...(answers ? { answers } : {}) }).then(() => this.permission())
        );
        sidebar.on("browse", () => {
            const open = this.sidebar.state.open;
            const origin = this.accounts.active()?.origin;
            if (open && origin) return vscode.env.openExternal(vscode.Uri.parse(`${origin}/polar?session=${encodeURIComponent(open.id)}`));
        });
    }

    private async client(): Promise<PolarisClient> {
        const client = await this.accounts.client();
        if (!client) throw new PolarisError("signedOut", vscode.l10n.t("Sign in to Polaris first."));
        return client;
    }

    async refresh(): Promise<void> {
        const rows = await listSessions(await this.client());
        this.sidebar.state.sessions = rows.map(sessionRow);
        this.sidebar.state.notice = "";
        this.sidebar.push();
    }

    close(): void {
        this.following?.abort();
        this.following = undefined;
        this.sidebar.state.open = null;
    }

    async openSession(id: string): Promise<void> {
        const client = await this.client();
        const { session } = await client.json(sdk.sessionDetailSchema, "GET", sessionPath(id));
        this.close();
        const open: OpenSession = {
            id: session.id,
            title: sessionRow(session).title,
            state: session.state,
            over: sdk.isSessionOver(session.state),
            items: [],
            permission: null,
            changes: null
        };
        this.sidebar.state.open = open;
        this.sidebar.state.tab = "code";
        this.sidebar.push();
        const abort = new AbortController();
        this.following = abort;
        // A new question need not change anything the stream sends, so it is also
        // asked for while the session is on screen.
        const asking = setInterval(() => {
            if (!open.over && this.sidebar.visible) void this.permission();
        }, 10_000);
        abort.signal.addEventListener("abort", () => clearInterval(asking), { once: true });
        let pending: ReturnType<typeof setTimeout> | undefined;
        // Frames arrive in bursts: the page is redrawn once for each.
        const draw = () => {
            pending ??= setTimeout(() => {
                pending = undefined;
                if (!abort.signal.aborted) this.sidebar.push();
            }, 100);
        };
        void follow(
            client,
            id,
            (type, data) => {
                if (type === "session") {
                    const next = sdk.sessionSchema.safeParse(data);
                    if (!next.success) return;
                    open.state = next.data.state;
                    open.over = sdk.isSessionOver(next.data.state);
                    void this.permission();
                } else {
                    const item = transcriptItem(type, data);
                    if (item && !open.items.some((entry) => entry.id === item.id)) open.items.push(item);
                    if (open.items.length > KEPT_ITEMS) open.items.splice(0, open.items.length - KEPT_ITEMS);
                }
                draw();
            },
            abort.signal
        ).catch((caught) => {
            this.sidebar.state.notice = describeError(caught);
            this.sidebar.push();
        });
    }

    /** What the open session is waiting on. A Polaris without the route shows none. */
    private async permission(): Promise<void> {
        const open = this.sidebar.state.open;
        if (!open) return;
        try {
            const client = await this.client();
            const answer = await client.json(sdk.sessionPermissionSchema, "GET", sessionPath(open.id, "/permission"));
            open.permission = answer.request;
        } catch (caught) {
            open.permission = null;
            this.sidebar.state.notice = describeError(caught);
        }
        if (this.sidebar.state.open === open) this.sidebar.push();
    }

    private async act(rest: string, body: unknown): Promise<void> {
        const open = this.sidebar.state.open;
        if (!open) return;
        const client = await this.client();
        this.sidebar.state.busy = true;
        this.sidebar.push();
        try {
            await client.request("POST", sessionPath(open.id, rest), { body });
            this.sidebar.state.notice = "";
        } finally {
            this.sidebar.state.busy = false;
            this.sidebar.push();
        }
    }

    private async stop(): Promise<void> {
        const confirm = vscode.l10n.t("Stop session");
        const picked = await vscode.window.showWarningMessage(
            vscode.l10n.t("Stop this session? Its work is kept."),
            { modal: true },
            confirm
        );
        if (picked === confirm) await this.act("/stop", {});
    }

    private async start(text: string): Promise<void> {
        const prompt = text.trim();
        if (!prompt || this.sidebar.state.busy) return;
        const client = await this.client();
        const repository = await currentRepository();
        const remote =
            repository?.state.remotes.find((entry) => entry.name === "origin") ?? repository?.state.remotes[0];
        const repo = repoFullName(remote?.fetchUrl ?? remote?.pushUrl ?? "");
        // The branch as the server knows it: one never pushed has nothing to start from.
        const upstream = repository?.state.HEAD?.upstream?.name;
        this.sidebar.state.busy = true;
        this.sidebar.push();
        try {
            const started = await client.json(sdk.startedSessionSchema, "POST", "/api/v1/sessions", {
                body: { prompt, repo, ...(repo && upstream ? { baseRef: upstream } : {}) }
            });
            if (started.queuedAt !== null)
                void vscode.window.showInformationMessage(vscode.l10n.t("The session is waiting in line, place {0}.", started.queuedAt));
            await this.openSession(started.session.id);
        } finally {
            this.sidebar.state.busy = false;
            this.sidebar.push();
        }
    }
}
