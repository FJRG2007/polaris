"use client";

/**
 * Which keys send from Polar's composers: Enter, or Ctrl/Cmd+Enter with Enter
 * left as a new line. Kept in this browser, as it is about this keyboard.
 */

import { useStoredSwitch } from "@/components/polar/stored-switch";

export function useSendWithModEnter(): readonly [boolean, (on: boolean) => void] {
    return useStoredSwitch("polar.sendWithModEnter");
}
