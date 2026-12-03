"use client";

/**
 * MyInstants, searched from this server. Two places use it: the add-sound
 * dialog's tab, where picking one hands the file to the same cut-and-save step
 * as an upload, and the soundboard in a call, where pressing one plays it to
 * the room at once - the way a GIF picker sends a GIF - and nothing is saved.
 *
 * Everything goes through this server (`/api/chat/myinstants`): the browser
 * never asks MyInstants for anything, so the reader's address stays here, and
 * a sound that is saved is served from Polaris like every other. Searches wait
 * for a pause in typing and for two letters, and a file fetched to be heard is
 * kept for the pick, so one action is one request.
 */

import { readPoll } from "@/lib/poll-fetch";
import * as mi from "@/lib/chat/myinstants";
import { useEffect, useRef, useState } from "react";
import { Button, Input, Skeleton } from "@polaris/ui";
import { Loader2, Play, Plus, RotateCw, Volume2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** How long typing has to pause before a search is sent. */
const DEBOUNCE_MS = 450;

type SearchAnswer = { page?: mi.MyInstantsPage; failure?: mi.MyInstantsFailure; error?: string };

/** A picked sound: its file and where it came from. */
export interface MyInstantsPick {
    readonly file: File;
    readonly source: mi.SoundSource;
}

/** Whether the tab is offered: this server reaches the internet. Remembered for
 *  a minute, so reopening the dialog does not ask again. */
let status: { at: number; online: boolean } | null = null;

export type MyInstantsStatus = "checking" | "online" | "offline";

/** Whether this server reaches MyInstants, with "checking" until it is known,
 *  so a screen can tell "not yet" from "no". */
export function useMyInstantsStatus(open: boolean): MyInstantsStatus {
    const known = (): MyInstantsStatus => (status ? (status.online ? "online" : "offline") : "checking");
    const [state, setState] = useState<MyInstantsStatus>(known);
    useEffect(() => {
        if (!open) return;
        if (status && Date.now() - status.at < 60_000) {
            setState(status.online ? "online" : "offline");
            return;
        }
        let live = true;
        readPoll<{ online: boolean }>("/api/chat/myinstants/status", {})
            .then((answer) => {
                status = { at: Date.now(), online: answer.online };
                if (live) setState(answer.online ? "online" : "offline");
            })
            .catch(() => {
                if (live) setState((current) => (current === "checking" ? "offline" : current));
            });
        return () => {
            live = false;
        };
    }, [open]);
    return state;
}

export function useMyInstantsOnline(open: boolean): boolean {
    return useMyInstantsStatus(open) === "online";
}

/** Where the panel is open: a space's settings, or a call's soundboard. */
export type MyInstantsPanelScope = { readonly spaceId: string } | { readonly meetingId: string };

/** One result pressed in a call, to be played to the room. */
export interface MyInstantsPlay {
    readonly slug: string;
    readonly name: string;
}

export function MyInstantsPanel({
    scope,
    disabled,
    onPicked,
    onPlay,
    initialText = "",
    autoFocus = false
}: {
    scope: MyInstantsPanelScope;
    /** What the box opens with: the call picker hands over what was typed. */
    initialText?: string;
    autoFocus?: boolean;
    disabled: boolean;
    /** The add-sound dialog: the file, to cut and save. */
    onPicked?: (pick: MyInstantsPick) => void;
    /** A call's soundboard: the result, to play to the room. */
    onPlay?: (sound: MyInstantsPlay) => void;
}) {
    const t = useTranslations("chat");
    const [text, setText] = useState(initialText);
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<readonly mi.MyInstantsResult[]>([]);
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const files = useRef(new Map<string, MyInstantsPick>());
    const player = useRef<HTMLAudioElement | null>(null);

    const link = mi.parseMyInstantsLink(text);
    const scopeKey = "spaceId" in scope ? `s:${scope.spaceId}` : `m:${scope.meetingId}`;
    const failureText = (reason: string | undefined): string => {
        switch (reason) {
            case "quota":
                return t("soundboardSettings.myInstantsQuota");
            case "offline":
                return t("soundboardSettings.myInstantsOffline");
            case "notFound":
                return t("soundboardSettings.myInstantsNotFound");
            case "tooLarge":
                return t("soundboardSettings.fileTooLarge");
            case "notAudio":
                return t("soundboardSettings.myInstantsNotAudio");
            case "busy":
                return t("soundboardSettings.myInstantsBusy");
            default:
                return t("soundboardSettings.myInstantsUnavailable");
        }
    };

    useEffect(() => {
        const next = mi.normalizeQuery(text);
        const timer = setTimeout(
            () => setQuery(link || next.length < mi.MYINSTANTS_QUERY_MIN ? "" : next),
            DEBOUNCE_MS
        );
        return () => clearTimeout(timer);
    }, [text, link]);

    useEffect(() => () => player.current?.pause(), []);

    useEffect(() => {
        setPage(1);
    }, [query]);

    useEffect(() => {
        if (!query) {
            setResults([]);
            setHasMore(false);
            setFailure(null);
            setLoading(false);
            return;
        }
        const controller = new AbortController();
        setLoading(true);
        setFailure(null);
        readPoll<SearchAnswer>(
            "/api/chat/myinstants",
            { ...scope, q: query, page: String(page) },
            controller.signal
        )
            .then((answer) => {
                if (answer.error) return setFailure(answer.error);
                if (!answer.page) return setFailure(failureText(answer.failure));
                const found = answer.page;
                setResults((before) => (page === 1 ? found.results : [...before, ...found.results]));
                setHasMore(found.hasMore);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailure(failureText(undefined));
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
        // failureText reads the catalog only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [query, page, scopeKey, attempt]);

    /** The file behind a result or the pasted link, fetched once. */
    const fetchPick = async (key: string, pick: { slug?: string; link?: string }) => {
        const kept = files.current.get(key);
        if (kept) return kept;
        const params = new URLSearchParams({ ...scope, ...pick });
        const response = await fetch(`/api/chat/myinstants/sound?${params.toString()}`, {
            cache: "no-store"
        });
        if (!response.ok) {
            const body = (await response.json().catch(() => null)) as { failure?: string } | null;
            throw new Error(body?.failure ?? "unavailable");
        }
        const blob = await response.blob();
        const title = decodeURIComponent(response.headers.get("x-sound-title") ?? "");
        const sourceUrl = decodeURIComponent(response.headers.get("x-sound-source") ?? "");
        const made: MyInstantsPick = {
            file: new File([blob], `${title || "sound"}.mp3`, { type: blob.type || "audio/mpeg" }),
            source: { sourceUrl, sourceTitle: title || mi.titleFromMediaUrl(sourceUrl) }
        };
        files.current.set(key, made);
        return made;
    };

    const run = async (key: string, pick: { slug?: string; link?: string }, use: boolean) => {
        setBusy(`${use ? "use" : "listen"}:${key}`);
        setFailure(null);
        try {
            const made = await fetchPick(key, pick);
            if (use) {
                player.current?.pause();
                onPicked?.(made);
            } else {
                player.current?.pause();
                const element = new Audio(URL.createObjectURL(made.file));
                player.current = element;
                void element.play().catch(() => undefined);
            }
        } catch (caught) {
            setFailure(failureText(caught instanceof Error ? caught.message : undefined));
        } finally {
            setBusy(null);
        }
    };

    /** Played to the room: no file to fetch here, the server fetches it. */
    const play = (slug: string, name: string) => {
        player.current?.pause();
        setFailure(null);
        onPlay?.({ slug, name });
    };

    const row = (key: string, name: string, pick: { slug?: string; link?: string }) => {
        const slug = pick.slug;
        return (
            <li key={key} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate text-sm" title={name}>
                    {name}
                </span>
                <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("soundboardSettings.myInstantsPreview", { name })}
                    title={t("soundboardSettings.myInstantsPreview", { name })}
                    // Hearing one here takes nothing from the room, so a call's
                    // cooldown does not hold it back.
                    disabled={(!onPlay && disabled) || busy !== null}
                    onClick={() => void run(key, pick, false)}
                >
                    {busy === `listen:${key}` ? (
                        <Loader2 className="size-3.5 shrink-0 animate-spin" />
                    ) : (
                        <Volume2 className="size-3.5 shrink-0" />
                    )}
                </Button>
                {onPlay ? (
                    slug ? (
                        <Button
                            size="sm"
                            variant="secondary"
                            aria-label={t("soundboard.play", { name })}
                            title={t("soundboard.play", { name })}
                            disabled={disabled}
                            onClick={() => play(slug, name)}
                        >
                            <Play className="size-3.5 shrink-0" />
                            {t("soundboard.myInstantsPlay")}
                        </Button>
                    ) : null
                ) : (
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={disabled || busy !== null}
                        onClick={() => void run(key, pick, true)}
                    >
                        {busy === `use:${key}` ? (
                            <Loader2 className="size-3.5 shrink-0 animate-spin" />
                        ) : (
                            <Plus className="size-3.5 shrink-0" />
                        )}
                        {t("soundboardSettings.myInstantsPick")}
                    </Button>
                )}
            </li>
        );
    };
    // A call plays an instant by its slug, so a pasted link is read for one;
    // a link straight to a file has none and is only heard here.
    const linkPick =
        link?.kind === "instant" ? { slug: link.slug } : { link: text.trim() };

    const searching = query !== "" && !link;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Input
                autoFocus={autoFocus}
                value={text}
                placeholder={t("soundboardSettings.myInstantsSearch")}
                aria-label={t("soundboardSettings.myInstantsSearch")}
                maxLength={2048}
                onChange={(event) => setText(event.target.value)}
            />
            <div className="max-h-56 min-w-0 overflow-y-auto overscroll-contain rounded-lg border border-border">
                {link ? (
                    <ul>{row(`link:${text.trim()}`, t("soundboardSettings.myInstantsLink"), onPlay ? linkPick : { link: text.trim() })}</ul>
                ) : !searching ? (
                    <p className="p-3 text-xs text-muted-foreground">
                        {t("soundboardSettings.myInstantsHint")}
                    </p>
                ) : loading && results.length === 0 ? (
                    <div className="flex flex-col gap-2 p-3" aria-busy>
                        <Skeleton className="h-6 w-full" />
                        <Skeleton className="h-6 w-full" />
                        <Skeleton className="h-6 w-full" />
                    </div>
                ) : results.length === 0 && !failure ? (
                    <p className="p-3 text-xs text-muted-foreground">
                        {t("soundboardSettings.myInstantsEmpty")}
                    </p>
                ) : (
                    <ul className="divide-y divide-border">
                        {results.map((result) => row(`slug:${result.slug}`, result.name, { slug: result.slug }))}
                    </ul>
                )}
                {searching && hasMore && results.length > 0 && (
                    <div className="border-t border-border p-1.5">
                        <Button
                            size="sm"
                            variant="ghost"
                            className="w-full"
                            disabled={loading}
                            onClick={() => setPage((current) => current + 1)}
                        >
                            {loading && <Loader2 className="size-3.5 shrink-0 animate-spin" />}
                            {t("soundboardSettings.myInstantsMore")}
                        </Button>
                    </div>
                )}
            </div>
            {onPlay && link?.kind === "media" && (
                <p className="text-xs text-muted-foreground">{t("soundboard.myInstantsPageLink")}</p>
            )}
            {failure && (
                <div className="flex min-w-0 items-center gap-2" role="alert">
                    <p className="min-w-0 flex-1 text-xs text-danger">{failure}</p>
                    {searching && (
                        <Button size="sm" variant="ghost" onClick={() => setAttempt((n) => n + 1)}>
                            <RotateCw className="size-3.5 shrink-0" />
                            {t("soundboardSettings.myInstantsRetry")}
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}
