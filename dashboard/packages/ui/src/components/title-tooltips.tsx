"use client";

/** Polaris's own tooltip for every `title` on the page, never the browser's box (`listenForTitles`). */
// enigma:tooltip-layer - mounted once in the root layout (apps/web/src/app/layout.tsx), so every app page gets it.

import { useEffect } from "react";
import { listenForTitles } from "../lib/title-tooltips";

export function TitleTooltips() {
    useEffect(() => listenForTitles(document), []);
    return null;
}
