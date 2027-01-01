"use client";

import { Markdown } from "./markdown.js";
import type { Attachment } from "./protocol.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePolarChat, type UsePolarChatOptions } from "./use-polar-chat.js";

const LABELS = {
    conversation: "Conversation",
    empty: "Ask anything.",
    placeholder: "Write a message",
    send: "Send",
    stop: "Stop",
    retry: "Try again",
    attach: "Attach a file",
    remove: "Remove",
    you: "You",
    assistant: "Assistant",
    thinking: "Writing...",
    tooLarge: "That file is too large (5 MB at most)."
};

export type PolarChatLabels = typeof LABELS;

export interface PolarChatProps extends UsePolarChatOptions {
    /** Any of the texts, in any language. */
    labels?: Partial<PolarChatLabels>;
    /** Whether files can be attached. Default true. */
    attachments?: boolean;
    theme?: "light" | "dark" | "system";
    className?: string;
}

const FILE_MOST = 5 * 1024 * 1024;

const readFile = (file: File): Promise<Attachment> =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: file.name, type: file.type, url: String(reader.result) });
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });

export function PolarChat(props: PolarChatProps): ReactNode {
    const { labels, attachments = true, theme = "system", className, ...options } = props;
    const text = { ...LABELS, ...labels };
    const chat = usePolarChat(options);
    const [draft, setDraft] = useState("");
    const [files, setFiles] = useState<Attachment[]>([]);
    const [problem, setProblem] = useState<string | null>(null);
    const log = useRef<HTMLDivElement>(null);
    const follow = useRef(true);

    // The newest words stay in view, unless the reader has scrolled up.
    useEffect(() => {
        if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
    }, [chat.messages]);

    const ready = !chat.streaming && (draft.trim() !== "" || files.length > 0);
    const submit = () => {
        if (!ready) return;
        follow.current = true;
        chat.send(draft.trim(), files);
        setDraft("");
        setFiles([]);
        setProblem(null);
    };

    const attach = async (list: FileList | null) => {
        const chosen = [...(list ?? [])];
        setProblem(chosen.some((file) => file.size > FILE_MOST) ? text.tooLarge : null);
        const read = await Promise.all(chosen.filter((file) => file.size <= FILE_MOST).map(readFile));
        setFiles((current) => [...current, ...read].slice(0, 10));
    };

    const waiting = chat.streaming && chat.messages.at(-1)?.role === "user";

    return (
        <div className={className ? `polar-chat ${className}` : "polar-chat"} data-theme={theme}>
            <div
                ref={log}
                className="polar-log"
                role="log"
                aria-label={text.conversation}
                aria-busy={chat.streaming}
                tabIndex={0}
                onScroll={(event) => {
                    const box = event.currentTarget;
                    follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
                }}
            >
                {chat.messages.length === 0 && <p className="polar-empty">{text.empty}</p>}
                {chat.messages.map((message) => (
                    <div key={message.id} className={`polar-message polar-${message.role}`}>
                        <span className="polar-hidden">{message.role === "user" ? text.you : text.assistant}: </span>
                        {message.role === "user" ? (
                            <p dir="auto" className="polar-plain">
                                {message.text}
                            </p>
                        ) : (
                            <Markdown text={message.text} />
                        )}
                        {message.attachments?.map((file, index) => (
                            <span key={index} className="polar-file" dir="auto">
                                {file.name}
                            </span>
                        ))}
                    </div>
                ))}
                {waiting && <p className="polar-empty">{text.thinking}</p>}
            </div>
            {(chat.error ?? problem) && (
                <div className="polar-error" role="alert">
                    <span dir="auto">{chat.error ?? problem}</span>
                    {chat.error && (
                        <button type="button" onClick={chat.retry}>
                            {text.retry}
                        </button>
                    )}
                </div>
            )}
            {files.length > 0 && (
                <ul className="polar-files">
                    {files.map((file, index) => (
                        <li key={index}>
                            <span dir="auto">{file.name}</span>
                            <button
                                type="button"
                                aria-label={`${text.remove} ${file.name}`}
                                onClick={() => setFiles((current) => current.filter((_, other) => other !== index))}
                            >
                                x
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <form
                className="polar-composer"
                onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                }}
            >
                {attachments && (
                    <label className="polar-attach" title={text.attach}>
                        <span className="polar-hidden">{text.attach}</span>
                        <span aria-hidden="true">+</span>
                        <input
                            type="file"
                            multiple
                            className="polar-hidden"
                            onChange={(event) => {
                                void attach(event.target.files);
                                event.target.value = "";
                            }}
                        />
                    </label>
                )}
                <textarea
                    value={draft}
                    rows={1}
                    dir="auto"
                    aria-label={text.placeholder}
                    placeholder={text.placeholder}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                        // Enter while an input method is composing picks a character, not send.
                        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                        event.preventDefault();
                        submit();
                    }}
                />
                {chat.streaming ? (
                    <button type="button" className="polar-send" onClick={chat.stop}>
                        {text.stop}
                    </button>
                ) : (
                    <button type="submit" className="polar-send" aria-disabled={!ready}>
                        {text.send}
                    </button>
                )}
            </form>
        </div>
    );
}
