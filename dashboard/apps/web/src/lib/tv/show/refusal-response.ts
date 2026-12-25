/** A refused send, in the caller's own language. Server-only. */

import { NextResponse } from "next/server";
import { readerWords } from "@/lib/i18n/reader-words";
import { ShowRefusal, type ShowRefusalCode } from "./service";

/** The answer for a refusal or its code; anything else is rethrown. */
export async function showRefusalResponse(error: unknown): Promise<Response> {
    const code =
        typeof error === "string"
            ? (error as ShowRefusalCode)
            : error instanceof ShowRefusal
              ? error.code
              : null;
    if (!code) throw error;
    const t = await readerWords("cast");
    return NextResponse.json({ error: t(`tv.errors.${code}`), code }, { status: 422 });
}
