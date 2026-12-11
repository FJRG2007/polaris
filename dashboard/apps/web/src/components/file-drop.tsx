"use client";

/**
 * Files dropped anywhere on a surface - a composer window, a comment box - are
 * attached, the way a mail client takes them: while a drag carrying files is
 * over the surface, an overlay says what letting go does, and the drop goes to
 * `onFiles` instead of the browser opening the file in place of the page.
 *
 * Capture-phase handlers, so a text area or editor inside never receives the
 * file as well and inserts its path or a picture of it. Drags that carry no
 * files (selected text, a link) pass through untouched.
 */

import { cn } from "@polaris/ui";
import { Paperclip } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";

/** Whether a drag carries files, readable before the drop. */
export function carriesFiles(event: Pick<DragEvent, "dataTransfer">): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

export function useFileDrop({
    onFiles,
    disabled = false
}: {
    onFiles: (files: File[]) => void;
    disabled?: boolean;
}) {
    const [over, setOver] = useState(false);
    // Enter and leave fire for every child crossed; the count says when the
    // drag has really left the surface.
    const depth = useRef(0);

    const dropProps = {
        onDragEnterCapture: (event: DragEvent) => {
            if (disabled || !carriesFiles(event)) return;
            event.preventDefault();
            depth.current += 1;
            setOver(true);
        },
        onDragOverCapture: (event: DragEvent) => {
            if (disabled || !carriesFiles(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
        },
        onDragLeaveCapture: (event: DragEvent) => {
            if (disabled || !carriesFiles(event)) return;
            depth.current = Math.max(0, depth.current - 1);
            if (depth.current === 0) setOver(false);
        },
        onDropCapture: (event: DragEvent) => {
            if (disabled || !carriesFiles(event)) return;
            event.preventDefault();
            event.stopPropagation();
            depth.current = 0;
            setOver(false);
            const files = Array.from(event.dataTransfer.files);
            if (files.length > 0) onFiles(files);
        }
    };

    return { over, dropProps };
}

/** What a surface shows while files are held over it. */
export function FileDropOverlay({
    over,
    label,
    className
}: {
    over: boolean;
    label: string;
    className?: string;
}) {
    if (!over) return null;
    return (
        <div
            role="status"
            className={cn(
                "pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-primary bg-primary/10 p-4",
                className
            )}
        >
            <span className="flex min-w-0 items-center gap-2 rounded-md bg-elevated px-3 py-2 text-sm font-medium shadow-sm">
                <Paperclip className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">{label}</span>
            </span>
        </div>
    );
}
