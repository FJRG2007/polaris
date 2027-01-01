/**
 * What the sidebar and the extension say to each other. The host owns the
 * state and sends it whole; a streaming answer also arrives in pieces. What
 * comes from the sidebar is parsed before anything acts on it.
 */

import { z } from "zod";
import type { SessionPermission } from "@polaris/sdk";

const id = z.string().min(1).max(200);
const text = z.string().max(400_000);
const path = z.string().min(1).max(4096);

const plain = <T extends string>(type: T) => z.object({ type: z.literal(type) });
const withId = <T extends string>(type: T) => z.object({ type: z.literal(type), id });
const withText = <T extends string>(type: T) => z.object({ type: z.literal(type), text });

export const fromView = z.discriminatedUnion("type", [
    plain("ready"),
    plain("reload"),
    plain("signIn"),
    z.object({ type: z.literal("tab"), tab: z.enum(["chat", "code"]) }),
    withText("send"),
    plain("stop"),
    plain("retry"),
    plain("newChat"),
    withId("model"),
    withText("copy"),
    withText("insert"),
    z.object({ type: z.literal("open"), text, lang: z.string().max(40) }),
    withId("removeChip"),
    plain("addContext"),
    z.object({ type: z.literal("complete"), query: z.string().max(200) }),
    z.object({ type: z.literal("pick"), path }),
    z.object({ type: z.literal("drop"), uris: z.array(z.string().max(4096)).max(20) }),
    z.object({ type: z.literal("review"), id, path }),
    z.object({ type: z.literal("decide"), id, path: path.nullable(), accept: z.boolean() }),
    plain("sessions"),
    withId("openSession"),
    plain("back"),
    withText("start"),
    withText("say"),
    plain("stopSession"),
    z.object({
        type: z.literal("answer"),
        requestId: id,
        choice: z.enum(["allow", "deny", "always"]),
        answers: z.record(z.string().max(500), z.string().max(4000)).optional()
    }),
    plain("browse"),
    plain("changes"),
    z.object({ type: z.literal("diff"), path })
]);
export type FromView = z.infer<typeof fromView>;

export interface ProposedFile {
    readonly path: string;
    status: "pending" | "accepted" | "rejected" | "refused";
    /** What the file was when proposed: its hash, or "new" when there was none. */
    readonly base: string;
}

export interface ChatMessage {
    readonly id: string;
    readonly role: "user" | "assistant";
    text: string;
    /** What was attached, sent to the model with the text. */
    context?: string;
    /** The names of what was attached. */
    attached?: string[];
    error?: string;
    files?: ProposedFile[];
}

export interface SessionRow {
    readonly id: string;
    readonly title: string;
    readonly where: string;
    readonly group: "needsYou" | "working" | "done";
    readonly state: string;
}

export interface TranscriptItem {
    readonly id: string;
    readonly who: "user" | "agent" | "tool" | "system";
    readonly label: string;
    readonly body: string;
}

export interface OpenSession {
    readonly id: string;
    title: string;
    state: string;
    over: boolean;
    items: TranscriptItem[];
    permission: SessionPermission["request"];
    changes: { path: string; status: string }[] | null;
}

export interface ViewState {
    signedIn: boolean;
    instance: string;
    tab: "chat" | "code";
    models: { id: string; name: string }[];
    model: string;
    messages: ChatMessage[];
    streaming: boolean;
    chips: { id: string; label: string }[];
    /** An error not tied to one message, saying what to do. */
    notice: string;
    sessions: SessionRow[] | null;
    open: OpenSession | null;
    busy: boolean;
}

export type ToView =
    | { type: "state"; state: ViewState }
    | { type: "delta"; id: string; text: string }
    | { type: "files"; files: string[] };

export function emptyState(): ViewState {
    return {
        signedIn: false,
        instance: "",
        tab: "chat",
        models: [],
        model: "auto",
        messages: [],
        streaming: false,
        chips: [],
        notice: "",
        sessions: null,
        open: null,
        busy: false
    };
}
