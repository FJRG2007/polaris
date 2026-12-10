"use client";

/** Polaris's own tooltip for every `title` on the site, never the browser's box (`@polaris/ui/title-tooltips`). */

import { useEffect } from "react";
import { listenForTitles } from "@polaris/ui/title-tooltips";

export function TitleTooltips() {
    useEffect(() => listenForTitles(document), []);
    return null;
}
