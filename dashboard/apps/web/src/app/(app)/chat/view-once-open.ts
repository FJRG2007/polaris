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
    /** Recorded as opened by the server, and then not shown here: the bytes
     *  were cut off on the way, or this device could not open the seal. */
    readonly lost?: true;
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

/**
 * Whether a refusal from the route means this account cannot open it again:
 * 404 (gone, spent, or not this reader's) and 409 (opened already, or its
 * own). A 410 is the route giving the open back after its storage failed -
 * nobody saw anything, so it can be tried again - and a 403 is a proof that
 * did not hold, which a second press asks afresh.
 */
export function refusalSpends(status: number): boolean {
    return status === 404 || status === 409;
}

/** What opening a sealed one needs, loaded before the open is spent on the server. */
type Openers = readonly [typeof import("@polaris/chat-crypto/file-content"), typeof import("@/lib/chat/e2ee/base64url")];

export async function openOnceHere(id: string, ref?: SealedFileRef): Promise<OpenedOnce | OnceRefusedHere> {
    // Loaded first: a module that would not load after the server recorded the
    // open would spend it for nothing. Not loading here is a press that can be
    // tried again.
    let openers: Openers | null = null;
    if (ref) {
        try {
            openers = await Promise.all([import("@polaris/chat-crypto/file-content"), import("@/lib/chat/e2ee/base64url")]);
        } catch (caught) {
            console.warn("polaris: what opens a sealed view-once file did not load:", caught);
            return { error: "", spent: false };
        }
    }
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
        return { error, spent: refusalSpends(response.status) };
    }
    // From here the server has recorded the open: whatever fails is spent and not shown.
    let bytes: Uint8Array<ArrayBuffer>;
    try {
        bytes = new Uint8Array(await response.arrayBuffer());
    } catch (caught) {
        console.warn("polaris: a view-once file was cut off on its way here:", caught);
        return { error: "", spent: true, lost: true };
    }
    let type = header(response, "Content-Type") || "application/octet-stream";
    if (ref && openers) {
        const [fileContent, base64] = openers;
        let key: Uint8Array | null = null;
        try {
            key = base64.fromText(ref.key);
            bytes = new Uint8Array(await fileContent.openFile(key, bytes, base64.fromText(ref.sha256)));
        } catch (caught) {
            console.warn("polaris: a sealed view-once file did not open here:", caught);
            // Recorded as opened by the server, and this device could not read it: nothing more to try.
            return { error: "", spent: true, lost: true };
        } finally {
            key?.fill(0);
        }
        type = ref.type;
    }
    const seconds = Number.parseInt(header(response, "X-Polaris-View-Seconds"), 10);
    let text: string | null;
    let url: string | null;
    try {
        text = viewOnceText(type) ? new TextDecoder().decode(bytes) : null;
        url = text === null ? URL.createObjectURL(new Blob([bytes], { type })) : null;
    } catch (caught) {
        console.warn("polaris: a view-once file could not be shown here:", caught);
        return { error: "", spent: true, lost: true };
    }
    return {
        type,
        url,
        text,
        seconds: Number.isInteger(seconds) && seconds > 0 ? seconds : null,
        watermark: decodedWatermark(header(response, "X-Polaris-Watermark"))
    };
}
