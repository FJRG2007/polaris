/**
 * Reading a picture or a recording on the server, for `/api/translate/image`
 * and `/api/translate/transcribe`: the host's document reader (which ends at
 * Polar's vision model) and Polar's transcription model, the failure as a code
 * the route words for the reader.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { failureOf, type ServeFailure, type Served } from "./serve";
import type { ImageLine } from "../model/media";

export interface MediaStatus {
    images: boolean;
    audio: boolean;
}

/** What this person can have read here; nothing when the host cannot say. */
export async function mediaStatus(userId: string): Promise<MediaStatus> {
    try {
        return await host.translateEngines.serverMediaStatus(userId);
    } catch {
        return { images: false, audio: false };
    }
}

/** The document reader's refusal as Translate words it. */
function readFailure(caught: unknown): ServeFailure {
    if (caught instanceof Error && caught.name === "DocumentReadRefusal") {
        const code = (caught as Error & { code?: string }).code;
        if (code === "not-configured") return "unavailable";
        if (code === "limit") return "limit";
        return "failed";
    }
    return failureOf(caught);
}

export async function readImage(userId: string, bytes: Uint8Array): Promise<Served<{ lines: ImageLine[] }>> {
    try {
        const read = await host.documents.readDocument(userId, { bytes, surface: "translate" });
        const lines = read.lines.map(
            (line): ImageLine => ({
                text: line.text,
                box: line.box ? [line.box[0], line.box[1], line.box[2], line.box[3]] : null
            })
        );
        return { ok: true, engine: "polar", lines };
    } catch (caught) {
        return { ok: false, failure: readFailure(caught) };
    }
}

export async function transcribeAudio(
    userId: string,
    bytes: Uint8Array,
    durationMs: number
): Promise<Served<{ text: string }>> {
    try {
        const answer = await host.translateEngines.serverTranscribe(userId, bytes, durationMs);
        return { ok: true, engine: "polar", text: answer.text };
    } catch (caught) {
        return { ok: false, failure: failureOf(caught) };
    }
}
