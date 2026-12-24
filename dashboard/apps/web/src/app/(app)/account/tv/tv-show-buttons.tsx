"use client";

/** The two buttons of a TV's row, under the words their wrapper hands down. */

import { useEffect, useRef, useState } from "react";
import { Button, cn, settingType } from "@polaris/ui";
import { FileUp, Loader2, MonitorUp } from "lucide-react";
import { canShareScreen } from "@/app/(app)/chat/call-media";
import type { CastSession } from "@/components/cast/cast-panel";
import { startTvShare } from "@/components/cast/tv-screen-share";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ShowOnTvDialog } from "@/components/cast/show-on-tv-dialog";

export interface TvShowProps {
    keyId: string;
    name: string;
}

export function TvShowButtons({ keyId, name }: TvShowProps) {
    const t = useTranslations("cast");
    const input = useRef<HTMLInputElement>(null);
    // Null until the browser is known, so the server and the first paint agree.
    const [screen, setScreen] = useState<boolean | null>(null);
    const [sending, setSending] = useState(false);
    const [session, setSession] = useState<CastSession | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => setScreen(canShareScreen()), []);

    const send = async (file: File): Promise<void> => {
        setSending(true);
        setError(null);
        try {
            const query = new URLSearchParams({ tv: keyId, name: file.name.slice(-200) });
            const response = await fetch(`/api/cast/tv-upload?${query.toString()}`, {
                method: "POST",
                headers: { "content-type": "application/octet-stream" },
                body: file
            });
            const answer = (await response.json()) as { session?: CastSession; error?: string };
            if (response.ok && answer.session) setSession(answer.session);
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
                    onClick={() => input.current?.click()}
                >
                    {sending ? (
                        <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                        <FileUp className="size-3.5" />
                    )}
                    {sending ? t("tv.file.sending") : t("tv.file.pick")}
                </Button>
                <input
                    ref={input}
                    type="file"
                    accept="image/*,video/*,audio/*,application/pdf"
                    className="hidden"
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void send(file);
                    }}
                />
            </div>
            {screen === false ? (
                <p className={settingType.hint}>{t("tv.share.unsupported")}</p>
            ) : null}
            {error ? (
                <p role="alert" className={cn(settingType.small, "text-danger-ink")}>
                    {error}
                </p>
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
