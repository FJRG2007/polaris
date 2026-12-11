"use client";

/** Polaris's own tooltip for every `title` on the page, never the browser's box (`listenForTitles`). */

import { useEffect } from "react";
import { listenForTitles } from "../lib/title-tooltips";

export function TitleTooltips() {
    useEffect(() => listenForTitles(document), []);
    return null;
}
