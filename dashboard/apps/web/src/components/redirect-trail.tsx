"use client";

/**
 * Says a screen rendered, which ends whatever chain of redirects led to it
 * (lib/redirect-loop). Only after it has stayed up: a screen that sends the
 * browser on by itself has not shown anybody anything.
 */

import { useEffect } from "react";
import { RENDERED_AFTER_MS, TRAIL_COOKIE } from "@/lib/redirect-loop";

export function RedirectTrail() {
    useEffect(() => {
        const timer = window.setTimeout(() => {
            document.cookie = `${TRAIL_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
        }, RENDERED_AFTER_MS);
        return () => window.clearTimeout(timer);
    });
    return null;
}
