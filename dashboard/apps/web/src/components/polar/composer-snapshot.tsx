"use client";

/**
 * "Take a photo" and "Capture screen" in the composer's menu: a picture to send
 * with an ordinary message, no call needed. The camera is the file picker's own
 * (`camera-capture.tsx`); a screen is one frame of what the person picks. Screen
 * capture is offered only where the browser can, which phones cannot.
 */

import { Camera, ScreenShare } from "lucide-react";
import { captureScreenOnce } from "@/lib/polar/call-vision";
import { canShareScreen } from "@/app/(app)/chat/call-media";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CameraCapture } from "@/components/file-picker/camera-capture";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DropdownMenuItem } from "@polaris/ui";

export function SnapshotItems({
    onPhoto,
    onFiles,
    onFailed
}: {
    /** Open the camera. */
    onPhoto: () => void;
    onFiles: (files: File[]) => void;
    onFailed: (message: string) => void;
}) {
    const t = useTranslations("polar");
    const screen = async () => {
        try {
            const file = await captureScreenOnce();
            if (file) onFiles([file]);
            else onFailed(t("voice.stage.shareFailed"));
        } catch (error) {
            // Closing the picker is an answer, not a failure.
            if ((error as Error)?.name !== "AbortError") onFailed(t("voice.stage.shareFailed"));
        }
    };
    return (
        <>
            <DropdownMenuItem onSelect={onPhoto}>
                <Camera />
                <span className="min-w-0 truncate">{t("plus.photo")}</span>
            </DropdownMenuItem>
            {typeof navigator !== "undefined" && canShareScreen() ? (
                <DropdownMenuItem onSelect={() => void screen()}>
                    <ScreenShare />
                    <span className="min-w-0 truncate">{t("plus.screenshot")}</span>
                </DropdownMenuItem>
            ) : null}
        </>
    );
}

export function PhotoDialog({
    open,
    onOpenChange,
    onFiles
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onFiles: (files: File[]) => void;
}) {
    const t = useTranslations("polar");
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("plus.photo")}</DialogTitle>
                </DialogHeader>
                {open ? (
                    <CameraCapture
                        kinds={{ photo: "image/jpeg", video: false }}
                        phone={window.matchMedia?.("(pointer: coarse)").matches ?? false}
                        onFiles={(files) => {
                            onFiles(files);
                            onOpenChange(false);
                        }}
                    />
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
