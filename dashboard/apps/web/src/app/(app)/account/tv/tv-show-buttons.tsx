"use client";

/** The buttons of a TV's row, under the words their wrapper hands down. */

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Button, cn, settingType } from "@polaris/ui";
import { FileUp, Loader2, MonitorUp, Presentation } from "lucide-react";
import { canShareScreen } from "@/app/(app)/chat/call-media";
import type { CastSession } from "@/components/cast/cast-panel";
import { startTvShare } from "@/components/cast/tv-screen-share";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ShowOnTvDialog } from "@/components/cast/show-on-tv-dialog";
import { ChooseFilesDialog } from "@/components/file-picker/choose-files-dialog";
import type { KeptPick } from "@/components/file-picker/as-files";
import { TV_PREFIX } from "@/lib/tv/show/media";

const TvPresenter = dynamic(
    async () => (await import("@/components/cast/tv-presenter")).TvPresenter,
    { ssr: false }
);

export interface TvShowProps {
    keyId: string;
    name: string;
}

export function TvShowButtons({ keyId, name }: TvShowProps) {
    const t = useTranslations("cast");
    const [picking, setPicking] = useState(false);
    // Null until the browser is known, so the server and the first paint agree.
    const [screen, setScreen] = useState<boolean | null>(null);
    const [sending, setSending] = useState(false);
    const [session, setSession] = useState<CastSession | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [presenting, setPresenting] = useState<CastSession | null>(null);
    /** A presentation already on this TV, sent from any of the person's devices. */
    const [running, setRunning] = useState<CastSession | null>(null);
    useEffect(() => setScreen(canShareScreen()), []);

    const present = (one: CastSession): void => {
        setSession(null);
        setPresenting(one);
    };
    /** What was just sent: a presentation opens its presenter view, anything else its remote. */
    const sent = (one: CastSession): void => (one.media === "slides" ? present(one) : setSession(one));

    useEffect(() => {
        let live = true;
        if (presenting) return;
        void fetch("/api/cast/sessions")
            .then(async (response) => {
                if (!response.ok) return;
                const { sessions } = (await response.json()) as { sessions: CastSession[] };
                const found = sessions.find(
                    (one) =>
                        one.deviceId === `${TV_PREFIX}${keyId}` &&
                        one.media === "slides" &&
                        one.state.phase !== "ended" &&
                        one.state.phase !== "failed"
                );
                if (live) setRunning(found ?? null);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [keyId, presenting]);

    const send = async (file: File): Promise<void> => {
        setSending(true);
        setError(null);
        try {
            const query = new URLSearchParams({ tv: keyId, name: file.name.slice(-200) });
            if (file.type) query.set("type", file.type);
            const response = await fetch(`/api/cast/tv-upload?${query.toString()}`, {
                method: "POST",
                headers: { "content-type": "application/octet-stream" },
                body: file
            });
            const answer = (await response.json()) as { session?: CastSession; error?: string };
            if (response.ok && answer.session) sent(answer.session);
            else setError(answer.error ?? t("tv.errors.failed"));
        } catch {
            setError(t("tv.errors.failed"));
        } finally {
            setSending(false);
        }
    };

    /** A file off a storage plays from where it is, with nothing uploaded. */
    const play = async (pick: KeptPick): Promise<void> => {
        setSending(true);
        setError(null);
        try {
            const response = await fetch("/api/cast/sessions", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    deviceId: `${TV_PREFIX}${keyId}`,
                    source: { kind: "drive", connection: pick.connectionId, path: pick.path },
                    title: pick.name.slice(-200)
                })
            });
            const answer = (await response.json()) as { session?: CastSession; error?: string };
            if (response.ok && answer.session) sent(answer.session);
            else setError(answer.error ?? t("tv.errors.failed"));
        } catch {
            setError(t("tv.errors.failed"));
        } finally {
            setSending(false);
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={screen !== true}
                    title={screen === false ? t("tv.share.unsupported") : undefined}
                    onClick={() =>
                        void startTvShare(
                            { keyId, name },
                            t("tv.share.title"),
                            t("tv.share.failed")
                        )
                    }
                >
                    <MonitorUp className="size-3.5" />
                    {t("tv.share.start")}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={sending}
                    onClick={() => setPicking(true)}
                >
                    {sending ? (
                        <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                        <FileUp className="size-3.5" />
                    )}
                    {sending ? t("tv.file.sending") : t("tv.file.pick")}
                </Button>
                {running ? (
                    <Button type="button" size="sm" className="gap-1.5" onClick={() => present(running)}>
                        <Presentation className="size-3.5" />
                        {t("tv.presenter.open")}
                    </Button>
                ) : null}
            </div>
            {screen === false ? (
                <p className={settingType.hint}>{t("tv.share.unsupported")}</p>
            ) : null}
            {error ? (
                <p role="alert" className={cn(settingType.small, "text-danger-ink")}>
                    {error}
                </p>
            ) : null}
            {picking ? (
                <ChooseFilesDialog
                    accept="image/*,video/*,audio/*,application/pdf,.pptx,.pptm,.ppsx,.potx"
                    onClose={() => setPicking(false)}
                    onFailed={setError}
                    onFiles={(files) => {
                        setPicking(false);
                        const file = files[0];
                        if (file) void send(file);
                    }}
                    onDrive={(picks) => {
                        setPicking(false);
                        const pick = picks[0];
                        if (pick) void play(pick);
                    }}
                />
            ) : null}
            {presenting ? (
                <TvPresenter session={presenting} onClose={() => setPresenting(null)} />
            ) : null}
            {session ? (
                <ShowOnTvDialog
                    title={session.title}
                    source={null}
                    session={session}
                    onClose={() => setSession(null)}
                />
            ) : null}
        </div>
    );
}
