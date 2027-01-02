"use client";

/** The reader's controller settings in the browser (see `use-saved-setting.ts`). */

import { useSavedSetting } from "../use-saved-setting";
import { DEFAULT_SETTINGS, sanitizeSettings, type ControllerSettings } from "./input";

export function useControllerSettings(): {
    settings: ControllerSettings;
    /** Resolves false when it could not be saved (and was put back). */
    save: (next: ControllerSettings) => Promise<boolean>;
} {
    return useSavedSetting<ControllerSettings>({
        url: "/api/arcade/controllers",
        cacheKey: "polaris.arcade.controllers",
        fallback: DEFAULT_SETTINGS,
        read: sanitizeSettings
    });
}
