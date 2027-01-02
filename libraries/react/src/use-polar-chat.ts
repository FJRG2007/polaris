"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ask, type Attachment, type ChatMessage } from "./protocol.js";

export interface UsePolarChatOptions {
    /** Where `createPolarHandler` answers. Default `/api/polar`. */
    endpoint?: string;
    headers?: Record<string, string>;
    initialMessages?: ChatMessage[];
    fetch?: typeof fetch;
}

export interface PolarChatState {
    messages: ChatMessage[];
    streaming: boolean;
    error: string | null;
    send(text: string, attachments?: Attachment[]): void;
    /** Keep what has arrived and stop the answer. */
    stop(): void;
    /** Ask the last message again. */
    retry(): void;
    clear(): void;
}

let count = 0;
const nextId = () => `polar-${Date.now().toString(36)}-${(count += 1)}`;

export function usePolarChat(options: UsePolarChatOptions = {}): PolarChatState {
    const [messages, setMessages] = useState<ChatMessage[]>(options.initialMessages ?? []);
    const [streaming, setStreaming] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const running = useRef<AbortController | null>(null);
    const latest = useRef(messages);
    const settings = useRef(options);
    latest.current = messages;
    settings.current = options;

    useEffect(() => () => running.current?.abort(), []);

    const run = useCallback(async (history: ChatMessage[]) => {
        const abort = new AbortController();
        running.current = abort;
        const id = nextId();
        let text = "";
        setMessages(history);
        setError(null);
        setStreaming(true);
        try {
            const { endpoint = "/api/polar", headers, fetch: send } = settings.current;
            for await (const piece of ask({ endpoint, headers, fetch: send, messages: history, signal: abort.signal })) {
                if (running.current !== abort) return;
                text += piece;
                setMessages([...history, { id, role: "assistant", text }]);
            }
        } catch (caught) {
            if (!abort.signal.aborted) setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
            if (running.current === abort) {
                running.current = null;
                setStreaming(false);
            }
        }
    }, []);

    const send = useCallback(
        (text: string, attachments?: Attachment[]) => {
            if (running.current || (!text.trim() && !attachments?.length)) return;
            const message: ChatMessage = {
                id: nextId(),
                role: "user",
                text,
                ...(attachments?.length ? { attachments } : {})
            };
            void run([...latest.current, message]);
        },
        [run]
    );

    const stop = useCallback(() => running.current?.abort(), []);

    const retry = useCallback(() => {
        if (running.current) return;
        const history = latest.current;
        const last = history.findLastIndex((message) => message.role === "user");
        if (last >= 0) void run(history.slice(0, last + 1));
    }, [run]);

    const clear = useCallback(() => {
        running.current?.abort();
        running.current = null;
        setMessages([]);
        setError(null);
        setStreaming(false);
    }, []);

    return { messages, streaming, error, send, stop, retry, clear };
}
