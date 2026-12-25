/**
 * The Router app's PIN lock for its API routes. Server-only. The screens and the
 * actions get it from requireUser; a route has to ask.
 */

import { NextResponse } from "next/server";
import { lockedScreenFor } from "@/lib/session";
import { readerWords } from "@/lib/i18n/reader-words";

/** The answer to send instead of Router data while the app is locked, else null. */
export async function routerLockRefusal(): Promise<Response | null> {
    const locked = await lockedScreenFor("/router");
    if (!locked) return null;
    const t = await readerWords("nav");
    return NextResponse.json(
        { error: t("appLock.title", { app: "Router" }), locked },
        { status: 423, headers: { "cache-control": "no-store" } }
    );
}
