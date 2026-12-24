"use client";

/**
 * The shared picture viewer (`@polaris/ui/image-viewer`), with what only the
 * dashboard has: its words, and the menu that copies, saves, forwards and
 * reports, which needs the address Polaris hands out and the conversation.
 * The public site renders the same viewer with its own words and no menu.
 */

import { useAppUrl } from "@/components/app-url";
import { MediaPlayer } from "@/components/media-player";
import { imageItems, savable } from "@/components/image-actions";
import { downloadFile } from "@/app/(app)/chat/links";
import { Download } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ImageViewer as SharedViewer,
    closesOnRelease,
    thumbnailOf,
    type ImageOrigin,
    type ViewedImage,
    type ViewerLabels
} from "@polaris/ui/image-viewer";

export { closesOnRelease, thumbnailOf, type ImageOrigin, type ViewedImage };

export function ImageViewer({
    onForward,
    onReport,
    ...props
}: {
    image: ViewedImage | null;
    onClose: () => void;
    origin?: ImageOrigin;
    gallery?: readonly ViewedImage[];
    onNavigate?: (image: ViewedImage) => void;
    /** Send it on. The conversation picker is the caller's - it already has one
     *  for forwarding a message, and a picture is a message. */
    onForward?: (messageId: string) => void;
    onReport?: (messageId: string) => void;
}) {
    const t = useTranslations("components");
    const baseUrl = useAppUrl();
    const labels: ViewerLabels = {
        zoomIn: t("viewer.zoomIn"),
        zoomOut: t("viewer.zoomOut"),
        more: t("viewer.more"),
        moreVideo: t("viewer.moreVideo"),
        close: t("viewer.close"),
        previous: t("viewer.previous"),
        next: t("viewer.next"),
        position: (index, count) => t("viewer.position", { index, count })
    };
    return (
        <SharedViewer
            {...props}
            labels={labels}
            videoPlayer={(image, ref) => (
                <MediaPlayer
                    kind="video"
                    src={image.url}
                    name={image.name}
                    poster={image.poster}
                    elementRef={(node) => ref(node as HTMLVideoElement | null)}
                    maxVideoHeight="80vh"
                    gestureZoom
                />
            )}
            menu={({ image, announce, Item, Separator }) =>
                // A video in the viewer offers saving it and nothing else, and
                // nothing at all where whoever sent it does not allow that.
                image.video ? (
                    image.downloadable !== false && savable(image.url) ? (
                        <Item onSelect={() => downloadFile(image.url, image.name)}>
                            <Download className="size-3.5" />
                            {t("images.downloadVideo")}
                        </Item>
                    ) : null
                ) : (
                    imageItems({ image, baseUrl, announce, onForward, onReport, Item, Separator })
                )
            }
        />
    );
}
