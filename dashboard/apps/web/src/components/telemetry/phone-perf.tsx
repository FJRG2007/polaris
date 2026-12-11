"use client";

/**
 * Starts the phone app's performance recording (`lib/phone-perf.ts`). Outside a
 * phone app it does nothing. The card that sends what it recorded is
 * `phone-perf-card.tsx`, kept apart so the signed-in layout that mounts this
 * carries no translations of its own.
 */

import { useEffect } from "react";
import * as phonePerf from "@/lib/phone-perf";

/** Mounted once in the signed-in layout; renders nothing. */
export function PhonePerf() {
    useEffect(() => phonePerf.installPhonePerf(), []);
    return null;
}
