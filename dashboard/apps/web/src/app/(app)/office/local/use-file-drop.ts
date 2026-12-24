"use client";

import { useEffect, useRef } from "react";
import { droppedFile, type ChosenFile } from "@/lib/office/local-files";

/**
 * A file dragged onto the screen.
 *
 * Listened for on the window, after everything inside it has had the event: an
 * editor that takes a dropped picture calls `preventDefault`, and its drop is
 * then left alone. Everything else is stopped from doing what a browser does
 * with a dropped file, which is to leave the page for it.
 */
export function useFileDrop(onFile: (chosen: ChosenFile) => void): void {
    const open = useRef(onFile);
    open.current = onFile;

    useEffect(() => {
        const carriesFile = (event: DragEvent): boolean =>
            !event.defaultPrevented && Boolean(event.dataTransfer?.types.includes("Files"));
        const over = (event: DragEvent): void => {
            if (carriesFile(event)) event.preventDefault();
        };
        const drop = (event: DragEvent): void => {
            if (!carriesFile(event) || !event.dataTransfer) return;
            event.preventDefault();
            void droppedFile(event.dataTransfer)
                .then((chosen) => {
                    if (chosen) open.current(chosen);
                })
                // A file that cannot be read is not opened; nothing was changed.
                .catch(() => undefined);
        };
        window.addEventListener("dragover", over);
        window.addEventListener("drop", drop);
        return () => {
            window.removeEventListener("dragover", over);
            window.removeEventListener("drop", drop);
        };
    }, []);
}
