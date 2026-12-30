"use client";

/**
 * "Join from the room's TV": the call on a meeting room's screen, and the remote
 * for it. Joining, leaving and muting stay the call's own controls on this
 * device; what is added here is the TV - which one, how it lays the call out,
 * and whether it plays the sound.
 *
 * Drawn only for somebody with a Polaris TV connected to their account.
 */

import * as store from "./room-tv-store";
import { Loader2, Tv } from "lucide-react";
import { useEffect, useState } from "react";
import { ROOM_LAYOUTS } from "@/lib/tv/show/room";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    SegmentedControl,
    Switch
} from "@polaris/ui";

export function RoomTvButton({ meetingId }: { meetingId: string }) {
    const t = useTranslations("chat");
    store.describeLoss((lost) => t("roomTv.dropped", { device: lost.deviceName }));
    const { tvs, session, error, busy } = store.useRoomTv();
    const [open, setOpen] = useState(false);

    useEffect(() => {
        void store.refreshRoomTv(meetingId);
    }, [meetingId]);

    if (tvs.length === 0 && !session) return null;

    const failed = t("roomTv.failed");
    const label = session
        ? t("roomTv.onTv", { device: session.deviceName })
        : t("roomTv.join");
    const waiting = session?.state.phase === "connecting" || session?.state.phase === "loading";

    return (
        <>
            <button
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={session !== null}
                onClick={() => {
                    setOpen(true);
                    void store.refreshRoomTv(meetingId);
                }}
                className={cn(
                    "rounded p-1.5 transition-colors",
                    session
                        ? "text-primary hover:bg-muted"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
            >
                <Tv className="size-4" />
            </button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <div className="flex min-w-0 flex-col gap-4">
                        <DialogHeader>
                            <DialogTitle>{t("roomTv.title")}</DialogTitle>
                            <DialogDescription>{t("roomTv.intro")}</DialogDescription>
                        </DialogHeader>
                        {session ? (
                            <>
                                <p role="status" className="min-w-0 text-sm">
                                    {waiting
                                        ? t("roomTv.waiting", { device: session.deviceName })
                                        : label}
                                </p>
                                <div className="flex min-w-0 flex-col gap-1.5">
                                    <span className="text-xs text-muted-foreground">
                                        {t("roomTv.layout")}
                                    </span>
                                    <SegmentedControl
                                        aria-label={t("roomTv.layout")}
                                        value={session.layout ?? "auto"}
                                        options={ROOM_LAYOUTS.map((layout) => ({
                                            value: layout,
                                            label: t(`roomTv.layouts.${layout}`),
                                            disabled: !session.allowed.includes("layout")
                                        }))}
                                        onValueChange={(layout) =>
                                            void store.controlRoomTv(
                                                { command: "layout", layout },
                                                failed
                                            )
                                        }
                                    />
                                </div>
                                <div className="flex min-w-0 items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="text-sm">{t("roomTv.sound")}</p>
                                        <p className="text-xs text-muted-foreground">
                                            {t("roomTv.soundHint")}
                                        </p>
                                    </div>
                                    <Switch
                                        aria-label={t("roomTv.sound")}
                                        checked={store.tvPlaysSound(session)}
                                        disabled={busy || !session.allowed.includes("mute")}
                                        onChange={(on) =>
                                            void store.controlRoomTv(
                                                { command: "mute", muted: !on },
                                                failed
                                            )
                                        }
                                    />
                                </div>
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() =>
                                        void store.controlRoomTv({ command: "stop" }, failed)
                                    }
                                >
                                    {t("roomTv.remove")}
                                </Button>
                            </>
                        ) : (
                            <div className="flex min-w-0 flex-col gap-2">
                                {tvs.map((tv) => (
                                    <Button
                                        key={tv.keyId}
                                        type="button"
                                        variant="outline"
                                        className="min-w-0 justify-start gap-2"
                                        disabled={busy}
                                        onClick={() => void store.putOnRoomTv(tv.keyId, failed)}
                                    >
                                        {busy ? (
                                            <Loader2 className="size-4 shrink-0 animate-spin" />
                                        ) : (
                                            <Tv className="size-4 shrink-0" />
                                        )}
                                        <span className="truncate" title={tv.name}>{tv.name}</span>
                                    </Button>
                                ))}
                            </div>
                        )}
                        {error ? (
                            <p role="alert" className="text-sm text-danger-ink">
                                {error}
                            </p>
                        ) : null}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
