"use client";

/** The images dropped or pasted into a terminal, small above it until the line
 *  they went in is sent: the terminal itself only shows their path. */

import { X } from "lucide-react";
import { Button } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

interface TerminalImage {
    readonly name: string;
    readonly url: string;
}

/** The most kept on screen; older ones make room. */
const MOST = 10;

export function useTerminalImages() {
    const [images, setImages] = useState<readonly TerminalImage[]>([]);
    const live = useRef(images);

    /** What is shown from now on; an address no longer shown is let go of. */
    const show = useCallback((next: readonly TerminalImage[]) => {
        for (const image of live.current) if (!next.includes(image)) URL.revokeObjectURL(image.url);
        live.current = next;
        setImages(next);
    }, []);

    const add = useCallback(
        (files: readonly File[]) => {
            const fresh = files
                .filter((file) => file.type.startsWith("image/"))
                .map((file) => ({ name: file.name, url: URL.createObjectURL(file) }));
            if (fresh.length > 0) show([...live.current, ...fresh].slice(-MOST));
        },
        [show]
    );

    const hide = useCallback(
        (url?: string) => {
            if (live.current.length > 0)
                show(url ? live.current.filter((image) => image.url !== url) : []);
        },
        [show]
    );

    useEffect(
        () => () => {
            for (const image of live.current) URL.revokeObjectURL(image.url);
            live.current = [];
        },
        []
    );

    return { images, add, hide };
}

export function TerminalImages({
    images,
    onHide
}: {
    images: readonly TerminalImage[];
    onHide: (url: string) => void;
}) {
    const t = useTranslations("common");
    if (images.length === 0) return null;
    return (
        <ul className="flex min-w-0 gap-2 overflow-x-auto p-1">
            {images.map((image) => (
                <li key={image.url} className="relative shrink-0">
                    <a href={image.url} target="_blank" rel="noopener noreferrer" title={image.name}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- the reader's own file, never uploaded to be shown */}
                        <img
                            src={image.url}
                            alt={image.name}
                            className="h-14 w-20 rounded-md border border-border object-cover"
                        />
                    </a>
                    <Button
                        size="icon-sm"
                        variant="secondary"
                        className="absolute right-0.5 top-0.5"
                        aria-label={t("terminal.hideImage", { name: image.name })}
                        onClick={() => onHide(image.url)}
                    >
                        <X />
                    </Button>
                </li>
            ))}
        </ul>
    );
}
