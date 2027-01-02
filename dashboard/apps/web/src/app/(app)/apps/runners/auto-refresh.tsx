"use client";

/** Reads the server screen again while somebody is looking at it, so a runner
 *  that took a job shows it. What is on screen stays until the answer is in. */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { pollWhileVisible } from "@polaris/ui";

export function AutoRefresh({ everyMs = 15_000 }: { everyMs?: number }) {
    const router = useRouter();
    useEffect(() => pollWhileVisible(() => router.refresh(), everyMs), [router, everyMs]);
    return null;
}
