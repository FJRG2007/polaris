"use client";

/**
 * What the menus keep in this browser: recent picks, a draft's words and
 * references so a reload loses neither, and which connected servers one
 * conversation switched on or off. All of it is bounded, and every reference is
 * checked again by the server when it is used.
 */

import { z } from "zod";
import { useCallback, useEffect, useRef, useState } from "react";
import { mentionSchema, mentionsSchema, type Mention } from "@/lib/polar/menu/mentions";

const RECENT_KEY = "polar.menu.recent";
const DRAFT_KEY = "polar.draft.";
const SERVERS_KEY = "polar.conversationServers";
const SERVERS_CHANGED = "polar:conversation-servers";
const RECENT_KEYS = 30;
const RECENT_MENTIONS = 5;
const CONVERSATIONS = 100;

function readJson<S extends z.ZodTypeAny>(
    store: "local" | "session",
    key: string,
    schema: S,
    empty: z.infer<S>
): z.infer<S> {
    try {
        const storage = store === "local" ? window.localStorage : window.sessionStorage;
        const parsed = schema.safeParse(JSON.parse(storage.getItem(key) ?? "null"));
        return parsed.success ? parsed.data : empty;
    } catch {
        return empty;
    }
}

function writeJson(store: "local" | "session", key: string, value: unknown): void {
    try {
        const storage = store === "local" ? window.localStorage : window.sessionStorage;
        if (value === null) storage.removeItem(key);
        else storage.setItem(key, JSON.stringify(value));
    } catch {
        // Not kept: this tab still has it until it is closed.
    }
}

const recentSchema = z.object({ keys: z.array(z.string()), mentions: z.array(mentionSchema) });
export type Recents = z.infer<typeof recentSchema>;

export function readRecents(): Recents {
    return readJson("local", RECENT_KEY, recentSchema, { keys: [], mentions: [] });
}

export function rememberPick(key: string, mention?: Mention): void {
    const now = readRecents();
    writeJson("local", RECENT_KEY, {
        keys: [key, ...now.keys.filter((one) => one !== key)].slice(0, RECENT_KEYS),
        mentions: mention
            ? [mention, ...now.mentions.filter((one) => one.label !== mention.label)].slice(
                  0,
                  RECENT_MENTIONS
              )
            : now.mentions
    });
}

const draftSchema = z.object({ text: z.string().max(100_000), mentions: mentionsSchema });

/**
 * The references of one composer, kept with its words under `key` for this tab
 * so a reload brings both back. `key` null keeps nothing.
 */
export function useDraftMentions(
    key: string | null,
    value: string,
    onRestore: (text: string) => void
) {
    const [mentions, setMentions] = useState<Mention[]>([]);
    const restored = useRef<string | null>(null);
    const latest = useRef({ value, onRestore });
    latest.current = { value, onRestore };

    useEffect(() => {
        if (key === null) return;
        const kept = readJson("session", DRAFT_KEY + key, draftSchema.nullable(), null);
        restored.current = key;
        setMentions(kept?.mentions ?? []);
        if (kept?.text && !latest.current.value) latest.current.onRestore(kept.text);
    }, [key]);

    // What the box held at the last render, so the first one, still empty,
    // does not wipe the draft it is about to bring back.
    const written = useRef(false);
    useEffect(() => {
        if (key === null || restored.current !== key) return;
        if (value) written.current = true;
        else if (!written.current) return;
        writeJson("session", DRAFT_KEY + key, value ? { text: value, mentions } : null);
    }, [key, value, mentions]);

    return [mentions, setMentions] as const;
}

const serversSchema = z.record(z.string(), z.record(z.string(), z.boolean()));

/** A conversation's own switches over the person's: server id -> on or off. */
export function useConversationServers(conversation: string) {
    const [all, setAll] = useState<z.infer<typeof serversSchema>>({});
    useEffect(() => {
        const sync = () => setAll(readJson("local", SERVERS_KEY, serversSchema, {}));
        sync();
        window.addEventListener(SERVERS_CHANGED, sync);
        window.addEventListener("storage", sync);
        return () => {
            window.removeEventListener(SERVERS_CHANGED, sync);
            window.removeEventListener("storage", sync);
        };
    }, []);

    const own = all[conversation];

    const isOn = useCallback(
        (server: string, otherwise: boolean) => own?.[server] ?? otherwise,
        [own]
    );

    const set = useCallback(
        (server: string, on: boolean) => {
            const now = readJson("local", SERVERS_KEY, serversSchema, {});
            const next = { ...now[conversation], [server]: on };
            const rest = Object.entries(now).filter(([id]) => id !== conversation);
            writeJson(
                "local",
                SERVERS_KEY,
                Object.fromEntries([...rest.slice(-(CONVERSATIONS - 1)), [conversation, next]])
            );
            window.dispatchEvent(new Event(SERVERS_CHANGED));
        },
        [conversation]
    );

    /** The servers a turn of this conversation leaves out. */
    const serversOff = useCallback(
        (general: readonly string[]) => {
            const off = new Set(general);
            for (const [server, on] of Object.entries(own ?? {})) {
                if (on) off.delete(server);
                else off.add(server);
            }
            return [...off];
        },
        [own]
    );

    return { isOn, set, serversOff };
}

export type ConversationServers = ReturnType<typeof useConversationServers>;
