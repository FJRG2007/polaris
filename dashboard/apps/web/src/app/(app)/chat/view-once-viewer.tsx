"use client";

/**
 * The screen a view-once file is seen on, in a browser or the desktop app.
 *
 * It is already spent when this opens (`view-once-open.ts`). What it adds is
 * the best a page can do against keeping it: no download, copy, drag or
 * context menu, the reader's name and the time across it, the timer the
 * sender chose, the content hidden while the window is in the background, and
 * on the desktop app the window kept out of screenshots and recordings where
 * the system allows it (`protectFromCapture`). A camera pointed at the screen
 * is out of its reach, and it does not claim otherwise.
 */

import { useEffect, useRef, useState } from "react";
import type { OpenedOnce } from "./view-once-open";
import { desktopBridge } from "@/lib/desktop-bridge";
import { attendingNow } from "@/components/use-attention";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, cn, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@polaris/ui";

const refuse = (event: { preventDefault(): void }) => event.preventDefault();

export function ViewOnceViewer({ opened, title, onClose }: { opened: OpenedOnce; title: string; onClose: () => void }) {
    const t = useTranslations("chat");
    const [left, setLeft] = useState(opened.seconds);
    const [away, setAway] = useState(false);
    const closing = useRef(onClose);
    useEffect(() => {
        closing.current = onClose;
    });

    // The timer the sender chose: it closes itself when it runs out.
    useEffect(() => {
        if (opened.seconds === null) return;
        const started = Date.now();
        const tick = window.setInterval(() => {
            const remaining = Math.max(0, opened.seconds! - Math.floor((Date.now() - started) / 1000));
            setLeft(remaining);
            if (remaining === 0) closing.current();
        }, 250);
        return () => window.clearInterval(tick);
    }, [opened.seconds]);

    // Hidden whenever the window is not the one in front, or a screenshot key went down.
    useEffect(() => {
        const check = () => setAway(!attendingNow());
        const key = (event: KeyboardEvent) => {
            if (event.key === "PrintScreen") setAway(true);
        };
        window.addEventListener("blur", check);
        window.addEventListener("focus", check);
        document.addEventListener("visibilitychange", check);
        window.addEventListener("keyup", key);
        return () => {
            window.removeEventListener("blur", check);
            window.removeEventListener("focus", check);
            document.removeEventListener("visibilitychange", check);
            window.removeEventListener("keyup", key);
        };
    }, []);

    // The desktop app keeps its window out of captures while this is up.
    useEffect(() => {
        const desktop = desktopBridge();
        void desktop?.protectFromCapture?.(true).catch(() => undefined);
        return () => void desktop?.protectFromCapture?.(false).catch(() => undefined);
    }, []);

    // Nothing of it outlives the viewer.
    useEffect(() => () => {
        if (opened.url) URL.revokeObjectURL(opened.url);
    }, [opened.url]);

    const kind = opened.type.split("/")[0];
    const guard = {
        onContextMenu: refuse,
        onCopy: refuse,
        onCut: refuse,
        onDragStart: refuse
    };

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-3xl" data-view-once-viewer="">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>
                        {left !== null ? t("viewOnce.closesIn", { seconds: left }) : t("viewOnce.untilClosed")}
                    </DialogDescription>
                </DialogHeader>
                <div className="relative flex min-h-40 min-w-0 select-none items-center justify-center overflow-hidden rounded-md bg-background" {...guard}>
                    <div className={cn("flex w-full min-w-0 items-center justify-center", away && "invisible")}>
                        {opened.text !== null ? (
                            <p className="max-h-[60vh] w-full overflow-y-auto overscroll-contain whitespace-pre-wrap break-words p-4 text-sm">{opened.text}</p>
                        ) : kind === "image" ? (
                            <img src={opened.url ?? undefined} alt={title} draggable={false} className="max-h-[70vh] max-w-full object-contain" />
                        ) : kind === "video" ? (
                            <video
                                src={opened.url ?? undefined}
                                autoPlay
                                controls
                                playsInline
                                controlsList="nodownload noremoteplayback noplaybackrate"
                                disablePictureInPicture
                                disableRemotePlayback
                                className="max-h-[70vh] max-w-full"
                            />
                        ) : (
                            <audio src={opened.url ?? undefined} autoPlay controls controlsList="nodownload noremoteplayback" className="w-full max-w-md p-4" />
                        )}
                    </div>
                    {opened.watermark && !away && (
                        <div aria-hidden className="pointer-events-none absolute inset-0 flex flex-col justify-around overflow-hidden opacity-30">
                            {[0, 1, 2].map((row) => (
                                <span key={row} className="-rotate-12 truncate whitespace-nowrap text-center text-sm font-medium text-foreground mix-blend-difference">
                                    {opened.watermark}
                                </span>
                            ))}
                        </div>
                    )}
                    {away && (
                        <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-muted-foreground">
                            {t("viewOnce.hiddenInBackground")}
                        </p>
                    )}
                </div>
                <DialogFooter>
                    <Button type="button" onClick={onClose}>
                        {t("viewOnce.close")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
