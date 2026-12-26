"use client";

/** The pictures of a rendered .pptx, decoded for the canvas that draws it. */

import { useEffect, useState } from "react";
import type { RenderSlide } from "@polaris/pptx-render";

/** The renderer's own image loader, as the dynamic import below hands it back.
 *  A type query, so naming it here pulls nothing into this bundle. */
type ImageLoader = ReturnType<typeof import("@polaris/genoffice-slides/images").createImageLoader>;

/**
 * Every image any page refers to, loaded once.
 *
 * The pages arrive with their pictures as `data:` URLs and the canvas needs
 * decoded images, keyed by that same URL. Both halves are the renderer's own -
 * the same walk that finds the URLs and the same loader that decodes them, so a
 * picture drawn in GenOffice's editor is a picture drawn here. That loader is
 * what rasterizes an EMF or a WMF, which no browser decodes and which a plain
 * `Image` would leave as an empty frame, and it is what hands the decoded ones
 * over in batches rather than leaving a deck blank until the last one settles.
 *
 * Loaded across the whole deck rather than per page: a template's logo is on
 * every page, and the alternative is decoding it again on each one.
 */
export function useDeckImages(
    slides: readonly RenderSlide[] | null
): Map<string, HTMLImageElement> {
    const [images, setImages] = useState<Map<string, HTMLImageElement>>(new Map());

    useEffect(() => {
        // A new deck starts with nothing decoded. Without this a deck with no
        // pictures shows the previous one's, since nothing would replace them.
        setImages(new Map());
        let loader: ImageLoader | null = null;
        let done = false;
        void (async () => {
            // Imported here rather than at the top: it carries a metafile
            // rasterizer, and this module is in the bundle of every file Drive
            // previews, not only a presentation.
            const engine = await import("@polaris/genoffice-slides/images");
            if (done) return;
            loader = engine.createImageLoader((entries) => {
                setImages((current) => {
                    const next = new Map(current);
                    for (const [url, image] of entries) next.set(url, image);
                    return next;
                });
            });
            loader.load(engine.collectImageUrls(slides ?? []));
        })();
        return () => {
            done = true;
            loader?.dispose();
        };
    }, [slides]);

    return images;
}
