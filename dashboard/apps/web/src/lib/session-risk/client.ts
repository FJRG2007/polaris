/**
 * The browser's half of the session risk engine: the device key, the soft
 * signals only a page can read, and the proof call that carries them.
 *
 * - The device key is an HMAC-SHA-512 key imported once, non-extractable, and
 *   kept in IndexedDB as a CryptoKey: script on the page can ask it to sign but
 *   never read it, and a copy of the cookies taken anywhere else does not have
 *   it. Its id is per account and survives sessions, which is what makes a
 *   browser "known" to the account.
 * - The fingerprint parts are digested here (SHA-256) so what leaves is a
 *   fixed-size digest; the server keys each one again (HMAC-SHA-512) before it
 *   is stored, so the stored value matches nothing outside this instance.
 * - The ad-blocker check is a local bait element, shown in the status popover
 *   only, and never sent anywhere. Nothing here asks any other server anything,
 *   and nothing probes for any extension but Polaris's own, which announces
 *   itself (`polaris:attest`).
 */

import * as recognition from "@/lib/device-sessions/device-recognition";
import { reportedPrivateMode } from "./private-mode";
import { FINGERPRINT_PARTS, polarisAppName, type FingerprintPart } from "@polaris/core";

export const RISK_ENDPOINT = "/api/session/risk";
const DB_NAME = "polaris-device-keys";
const STORE = "keys";

function secure(): boolean {
    return (
        typeof window !== "undefined" &&
        window.isSecureContext &&
        Boolean(globalThis.crypto?.subtle)
    );
}

/** Whether this browser can hold a non-extractable device key. */
export function deviceKeyCapable(): boolean {
    return secure() && typeof indexedDB !== "undefined";
}

/** Whether this browser can hold a passkey on this device. */
export async function passkeyCapable(): Promise<boolean> {
    try {
        const credential = (
            window as {
                PublicKeyCredential?: {
                    isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
                };
            }
        ).PublicKeyCredential;
        return typeof credential?.isUserVerifyingPlatformAuthenticatorAvailable === "function"
            ? await credential.isUserVerifyingPlatformAuthenticatorAvailable()
            : false;
    } catch {
        return false;
    }
}

function openStore(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("indexeddb"));
    });
}

async function withStore<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
    const db = await openStore();
    try {
        return await new Promise<T>((resolve, reject) => {
            const request = run(db.transaction(STORE, mode).objectStore(STORE));
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error ?? new Error("indexeddb"));
        });
    } finally {
        db.close();
    }
}

export async function readDeviceKey(keyId: string): Promise<CryptoKey | null> {
    try {
        const key = await withStore<unknown>("readonly", (store) => store.get(keyId));
        return key instanceof CryptoKey ? key : null;
    } catch {
        return null;
    }
}

/** Every key id this browser holds, for a session not bound yet. */
export async function heldKeyIds(): Promise<string[]> {
    try {
        const keys = await withStore<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
        return keys.filter((key): key is string => typeof key === "string");
    } catch {
        return [];
    }
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

function toBase64Url(bytes: ArrayBuffer): string {
    let binary = "";
    for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Import the key the server handed over, non-extractable, and keep it. The
 *  raw bytes are dropped as soon as this returns. */
export async function storeDeviceKey(keyId: string, raw: string): Promise<CryptoKey> {
    const bytes = fromBase64Url(raw);
    const key = await crypto.subtle.importKey(
        "raw",
        bytes,
        { name: "HMAC", hash: "SHA-512" },
        false,
        ["sign"]
    );
    bytes.fill(0);
    await withStore("readwrite", (store) => store.put(key, keyId));
    return key;
}

export async function signChallenge(key: CryptoKey, challenge: string): Promise<string> {
    const message = new TextEncoder().encode(`polaris-session-proof\u0000${challenge}`);
    return toBase64Url(await crypto.subtle.sign("HMAC", key, message));
}

async function digest(value: string): Promise<string> {
    if (!secure()) return value.slice(0, 512);
    return toBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

const FONTS = [
    "Arial",
    "Calibri",
    "Cambria",
    "Consolas",
    "Courier New",
    "Georgia",
    "Helvetica",
    "Menlo",
    "Monaco",
    "Roboto",
    "Segoe UI",
    "SF Pro Text",
    "Tahoma",
    "Times New Roman",
    "Ubuntu",
    "Verdana"
];

function canvasPart(): string {
    const canvas = document.createElement("canvas");
    canvas.width = 220;
    canvas.height = 30;
    const context = canvas.getContext("2d");
    if (!context) return "";
    context.textBaseline = "top";
    context.font = "14px Arial";
    context.fillStyle = "#f60";
    context.fillRect(100, 1, 62, 20);
    context.fillStyle = "#069";
    context.fillText("Polaris session check", 2, 15);
    return canvas.toDataURL();
}

function webglPart(): string {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    if (!gl) return "";
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const vendor = info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const renderer = info
        ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
    return `${String(vendor)}|${String(renderer)}`;
}

function fontsPart(): string {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return "";
    const sample = "mmmmmmmmmmlli10OO";
    const width = (font: string) => {
        context.font = `16px ${font}`;
        return context.measureText(sample).width;
    };
    const base = width("monospace");
    return FONTS.filter((font) => width(`"${font}", monospace`) !== base).join(",");
}

function hintsPart(): string {
    const data = (
        navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } }
    ).userAgentData;
    return data ? `${data.platform ?? ""}|${data.mobile ? 1 : 0}` : "";
}

/** The fingerprint parts this page can read, each digested. */
export async function collectFingerprint(): Promise<Partial<Record<FingerprintPart, string>>> {
    const read: Record<FingerprintPart, () => string> = {
        canvas: canvasPart,
        webgl: webglPart,
        fonts: fontsPart,
        screen: () =>
            `${screen.width}x${screen.height}x${screen.colorDepth}@${window.devicePixelRatio}`,
        timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
        hints: hintsPart
    };
    const out: Partial<Record<FingerprintPart, string>> = {};
    for (const part of FINGERPRINT_PARTS) {
        try {
            const value = read[part]();
            if (value) out[part] = await digest(value);
        } catch {
            // A part the browser will not give is simply not reported.
        }
    }
    return out;
}

/**
 * The hardware parts this page can read for recognizing its device from
 * another browser (`@polaris/core` device-recognition), each digested here so
 * no raw value leaves. Only parts that stay put across browsers on one
 * computer: no canvas, audio rendering, languages or zoom.
 */
export async function collectRecognition(): Promise<
    Partial<Record<recognition.RecognitionPart, string>>
> {
    const nav = navigator as Navigator & {
        deviceMemory?: number;
        userAgentData?: { platform?: string };
    };
    const media = async () => {
        if (!navigator.mediaDevices?.enumerateDevices) return "";
        // Counts only, and only the inputs: without a permission no labels or
        // ids are given, and one browser hides the outputs.
        const devices = await navigator.mediaDevices.enumerateDevices();
        const count = (kind: MediaDeviceKind) =>
            devices.filter((device) => device.kind === kind).length;
        return `${count("audioinput")}:${count("videoinput")}`;
    };
    const read: Record<recognition.RecognitionPart, () => string | Promise<string>> = {
        gpu: () => {
            const renderer = webglPart().split("|")[1] ?? "";
            return renderer ? recognition.normalizeGpu(renderer) : "";
        },
        fonts: fontsPart,
        // The screen in device pixels, so a zoomed or scaled browser reads alike.
        // Only Chromium (the one with client hints) folds its zoom into the ratio.
        screen: () =>
            recognition.screenPart(
                screen.width,
                screen.height,
                screen.colorDepth,
                window.devicePixelRatio || 1,
                nav.userAgentData
                    ? recognition.chromiumZoom(window.outerWidth, window.innerWidth)
                    : 1
            ),
        cores: () => (navigator.hardwareConcurrency ? String(navigator.hardwareConcurrency) : ""),
        memory: () => (nav.deviceMemory ? String(nav.deviceMemory) : ""),
        timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
        platform: () =>
            recognition.platformFamily(nav.userAgentData?.platform ?? navigator.platform ?? ""),
        touch: () => String(navigator.maxTouchPoints ?? 0),
        media
    };
    const out: Partial<Record<recognition.RecognitionPart, string>> = {};
    for (const part of recognition.RECOGNITION_PARTS) {
        try {
            const value = await read[part]();
            if (value) out[part] = await digest(value);
        } catch {
            // A part the browser will not give is simply not reported.
        }
    }
    return out;
}

/**
 * Whether an ad blocker hid a bait element. Local only: shown in the status
 * popover, never sent to the server and never a risk input. Null when it could
 * not be told.
 */
export async function detectAdBlocker(): Promise<boolean | null> {
    if (typeof document === "undefined" || !document.body) return null;
    const bait = document.createElement("div");
    bait.className = "adsbox ad-banner ad-placement pub_300x250 text-ad";
    bait.setAttribute("aria-hidden", "true");
    bait.style.cssText = "position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;";
    bait.innerHTML = "&nbsp;";
    document.body.appendChild(bait);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const style = getComputedStyle(bait);
    const hidden =
        bait.offsetHeight === 0 || style.display === "none" || style.visibility === "hidden";
    bait.remove();
    return hidden;
}

/** The browser's name, from what it reports about itself. */
export function browserName(): string {
    // The Polaris app is an Electron window or a phone WebView, whose brand
    // hints say Chrome; its own token in the user-agent says what it is.
    const app = polarisAppName(navigator.userAgent);
    if (app) return app;
    const data = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } })
        .userAgentData;
    const brand = data?.brands
        ?.map((entry) => entry.brand)
        .find((name) => !/not.?a.?brand|chromium/i.test(name));
    if (brand) return brand.replace(/^Google /, "");
    const agent = navigator.userAgent;
    if (/Edg\//.test(agent)) return "Edge";
    if (/OPR\//.test(agent)) return "Opera";
    if (/Firefox\//.test(agent)) return "Firefox";
    if (/Chrome\//.test(agent)) return "Chrome";
    if (/Safari\//.test(agent)) return "Safari";
    return "Unknown browser";
}

/** The Polaris extension's statement, when it is installed and connected to
 *  this account. Asked once; answered by the extension's page script only. */
export function extensionStatement(timeoutMs = 800): Promise<string | null> {
    return new Promise((resolve) => {
        const done = (value: string | null) => {
            window.removeEventListener("message", listen);
            resolve(value);
        };
        const listen = (event: MessageEvent) => {
            if (event.source !== window || event.origin !== window.location.origin) return;
            const data = event.data as { type?: unknown; attestation?: unknown } | null;
            if (data?.type === "polaris:attest" && typeof data.attestation === "string")
                done(data.attestation.slice(0, 200));
        };
        window.addEventListener("message", listen);
        window.postMessage({ type: "polaris:attest-request" }, window.location.origin);
        setTimeout(() => done(null), timeoutMs);
    });
}

export interface ProofResult {
    readonly ended: boolean;
    readonly status: unknown;
    /** The server always answers `false` now (BUG-0387): a lost key, rotor or
     *  DBSC cookie only unbinds the session and re-enrolls, never asks again. */
    readonly askAgain?: boolean;
}

/** Whether a 401 is the server ending this session as stolen, rather than a
 *  session that simply is not signed in any more. */
async function endedAsStolen(answer: Response): Promise<boolean> {
    if (answer.status !== 401) return false;
    const body = (await answer.json().catch(() => null)) as { error?: unknown } | null;
    return body?.error === "session-ended";
}

async function post(body: unknown): Promise<Response> {
    return fetch(RISK_ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
}

/**
 * One proof round: read the challenge, sign it with the bound key (or a key
 * this browser already holds for the account, or enroll one), and report the
 * soft signals. Returns whether the server ended the session.
 */
export async function proveSession(): Promise<ProofResult> {
    const opened = await fetch(RISK_ENDPOINT, { credentials: "same-origin", cache: "no-store" });
    if (!opened.ok) return { ended: false, status: null };
    const { challenge, keyId, knownKeyIds } = (await opened.json()) as {
        challenge: string;
        keyId: string | null;
        knownKeyIds?: string[];
    };
    const capable = deviceKeyCapable();
    let proof: { keyId: string; signature: string } | null = null;
    let keyMissing = false;
    if (capable) {
        if (keyId) {
            const key = await readDeviceKey(keyId);
            if (key) proof = { keyId, signature: await signChallenge(key, challenge) };
            else keyMissing = true;
        } else {
            const known = new Set(knownKeyIds ?? []);
            for (const held of (await heldKeyIds()).filter((id) => known.has(id))) {
                const key = await readDeviceKey(held);
                if (key) {
                    proof = { keyId: held, signature: await signChallenge(key, challenge) };
                    break;
                }
            }
        }
    }
    const [privateMode, fingerprint, extension, hardware] = await Promise.all([
        reportedPrivateMode(),
        collectFingerprint(),
        extensionStatement(),
        collectRecognition().catch(() => ({}))
    ]);
    const report = {
        challenge,
        proof,
        keyMissing,
        capable,
        privateMode,
        fingerprint,
        extension,
        recognition: hardware
    };
    let answer = await post(report);
    if (answer.status === 401) return { ended: await endedAsStolen(answer), status: null };
    if (!answer.ok) return { ended: false, status: null };
    let body = (await answer.json()) as {
        enroll: { keyId: string; key: string } | null;
        status: unknown;
        askAgain?: boolean;
    };
    if (body.askAgain === true) return { ended: false, status: body.status, askAgain: true };
    if (body.enroll && capable) {
        try {
            const key = await storeDeviceKey(body.enroll.keyId, body.enroll.key);
            answer = await post({
                ...report,
                proof: { keyId: body.enroll.keyId, signature: await signChallenge(key, challenge) }
            });
            if (answer.status === 401) return { ended: await endedAsStolen(answer), status: null };
            if (answer.ok) body = (await answer.json()) as typeof body;
        } catch {
            // Could not keep the key: the session simply stays unbound.
        }
    }
    return { ended: false, status: body.status };
}
