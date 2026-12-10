"use client";

/** Polaris's own tooltip for every `title` on every page, never the browser's box (`@polaris/ui`'s `listenForTitles`). */

import { useEffect } from "react";
import { listenForTitles } from "@polaris/ui";

export function TitleTooltips() {
    useEffect(() => listenForTitles(document), []);
    return null;
}
