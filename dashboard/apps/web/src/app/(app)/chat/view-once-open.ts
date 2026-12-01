/**
 * Open a view-once file in this browser or the desktop app: the one open is
 * recorded by the server before it answers a byte (`api/chat/attachments/[id]/once`),
 * so whatever happens after, it is spent for this account on every device.
 *
 * A sealed one arrives as the blob its message names and is opened here with
 * the key from the seal (`viewOnceRef`), checked against its digest. Nothing
 * is kept: the caller revokes the URL when the viewer closes.
 */

import type { SealedFileRef } from "@/lib/chat/e2ee/sealed-chat";
import { viewOnceText } from "@/lib/chat/view-once-choice";

export interface OpenedOnce {
    readonly type: string;
    /** An object URL for a photo, video or recording; null for a text. */
    readonly url: string | null;
    /** The words of a view-once text; null for anything else. */
    readonly text: string | null;
    /** How long it stays up, or null for until closed. */
    readonly seconds: number | null;
    /** The reader's name and the time to draw across it, or empty. */
    readonly watermark: string;
}

export interface OnceRefusedHere {
    /** What the server said, in the reader's words; empty when it said nothing usable. */
    readonly error: string;
    /** Whether it can no longer be opened by this account (opened, gone, or its own). */
    readonly spent: boolean;
}

function header(response: Response, name: string): string {
    return response.headers.get(name)?.trim() ?? "";
}

function decodedWatermark(raw: string): string {
    try {
        return decodeURIComponent(raw).slice(0, 120);
    } catch {
        return "";
    }
}

export async function openOnceHere(id: string, ref?: SealedFileRef): Promise<OpenedOnce | OnceRefusedHere> {
    let response: Response;
    try {
        response = await fetch(`/api/chat/attachments/${encodeURIComponent(id)}/once`, {
            method: "POST",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: "browser" })
        });
    } catch {
        return { error: "", spent: false };
    }
    if (!response.ok) {
        const answer: unknown = await response.json().catch(() => null);
        const error = typeof (answer as { error?: unknown } | null)?.error === "string" ? String((answer as { error: string }).error) : "";
        return { error, spent: response.status === 404 || response.status === 409 || response.status === 410 };
    }
    let bytes = new Uint8Array(await response.arrayBuffer());
    let type = header(response, "Content-Type") || "application/octet-stream";
    if (ref) {
        const [fileContent, base64] = await Promise.all([import("@polaris/chat-crypto/file-content"), import("@/lib/chat/e2ee/base64url")]);
        const key = base64.fromText(ref.key);
        try {
            bytes = new Uint8Array(await fileContent.openFile(key, bytes, base64.fromText(ref.sha256)));
        } catch (caught) {
            console.warn("polaris: a sealed view-once file did not open here:", caught);
            // Recorded as opened by the server, and this device could not read it: nothing more to try.
            return { error: "", spent: true };
        } finally {
            key.fill(0);
        }
        type = ref.type;
    }
    const seconds = Number.parseInt(header(response, "X-Polaris-View-Seconds"), 10);
    const text = viewOnceText(type) ? new TextDecoder().decode(bytes) : null;
    return {
        type,
        url: text === null ? URL.createObjectURL(new Blob([bytes], { type })) : null,
        text,
        seconds: Number.isInteger(seconds) && seconds > 0 ? seconds : null,
        watermark: decodedWatermark(header(response, "X-Polaris-Watermark"))
    };
}
