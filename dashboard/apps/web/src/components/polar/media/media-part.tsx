"use client";

/** A chat answer's call to the image or video tool, drawn as its card. */

import dynamic from "next/dynamic";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { Button, useToast } from "@polaris/ui";
import type { MediaItem } from "@/lib/polar/media/shared";
import { polarAttachmentId } from "@/lib/polar/shared";
import { post } from "@/components/polar/media/media-api";
import type { FileUIPart, UIMessage } from "ai";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as shared from "@/lib/polar/media/shared";
import { MediaCard, MediaPlaceholder, MediaProblem } from "@/components/polar/media/media-card";

export function isMediaPart(part: UIMessage["parts"][number]): boolean {
    return (
        part.type === `tool-${shared.POLAR_IMAGE_TOOL}` ||
        part.type === `tool-${shared.POLAR_VIDEO_TOOL}`
    );
}

export function MediaPart({ part }: { part: UIMessage["parts"][number] }) {
    const t = useTranslations("polar");
    const call = part as unknown as { state: string; input?: unknown; output?: unknown };
    const video = part.type === `tool-${shared.POLAR_VIDEO_TOOL}`;
    if (call.state === "output-error") return <MediaProblem code="failed" />;
    if (call.state !== "output-available") {
        const aspect = (call.input as { aspect?: unknown } | undefined)?.aspect;
        return (
            <MediaPlaceholder
                kind={video ? "video" : "image"}
                aspect={typeof aspect === "string" ? aspect : null}
                label={t(video ? "media.makingVideo" : "media.makingImage")}
            />
        );
    }
    const output = shared.mediaToolOutputSchema.safeParse(call.output);
    if (!output.success) return <MediaProblem code="failed" />;
    if ("error" in output.data) return <MediaProblem code={output.data.error} />;
    return <MediaCard mediaId={output.data.mediaId} />;
}

const MediaEditor = dynamic(() =>
    import("@/components/polar/media/media-editor").then((module) => module.MediaEditor)
);

/** "Edit" for each picture the person attached to a message. */
export function EditAttached({ files }: { files: readonly FileUIPart[] }) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [editing, setEditing] = useState<string | null>(null);
    const pictures = files.flatMap((file) => {
        const id = file.mediaType.startsWith("image/") ? polarAttachmentId(file.url) : null;
        return id ? [{ id, name: file.filename ?? file.mediaType }] : [];
    });
    if (pictures.length === 0) return null;
    const open = async (attachmentId: string) => {
        const answer = await post<{ item: MediaItem }>("/api/polar/media", {
            action: "import",
            attachmentId
        });
        if (answer.ok) setEditing(answer.data.item.id);
        else toast.show({ title: t(`media.errors.${answer.code}`) });
    };
    return (
        <div className="flex flex-wrap justify-end gap-1">
            {pictures.map((picture) => (
                <Button
                    key={picture.id}
                    variant="ghost"
                    size="xs"
                    title={picture.name}
                    onClick={() => void open(picture.id)}
                >
                    <Pencil />
                    <span className="max-w-40 truncate">
                        {pictures.length > 1
                            ? t("media.editNamed", { name: picture.name })
                            : t("media.edit")}
                    </span>
                </Button>
            ))}
            {editing ? <MediaEditor mediaId={editing} onClose={() => setEditing(null)} /> : null}
        </div>
    );
}
