"use client";

/** The reader's outfit and glider in the browser (see `use-saved-setting.ts`). */

import { useSavedSetting } from "../use-saved-setting";
import { DEFAULT_LOOK, readLook, type Look } from "./catalog";

export function useLook() {
    return useSavedSetting<Look>({
        url: "/api/arcade/look",
        cacheKey: "polaris.arcade.look",
        fallback: DEFAULT_LOOK,
        read: readLook
    });
}
