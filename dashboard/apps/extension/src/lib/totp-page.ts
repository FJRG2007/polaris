/**
 * Finding a two-factor setup on a page: the words around it, the pictures that
 * could be its QR, and the key written out for a camera that cannot read it.
 *
 * Reads the document and nothing else. Which picture really is the QR is for the
 * decoder to say.
 */

import { cleanSecret } from "@/lib/otpauth";

/** An authenticator app or a second step, named. */
const AUTHENTICATOR =
    /authenticat|two[- ]?(factor|step)|\b[2m]fa\b|one[- ]time (code|password|passcode)|verification app|autenticaci[oó]n|autentica[cç]|autenticador|autenticazione|autenticatore|dos pasos|authentification|double facteur|deux [ée]tapes|zwei[- ]?faktor|zweistufig|verificatie|tweestaps|認証|二段階|二要素|验证器|身份验证|两步验证|인증/i;
/** A QR to scan, named. */
const QR = /\bQR\b|QR[- ]?code|code QR|c[oó]digo QR|二维码|二次元コード|QRコード/i;
/** The key offered for typing by hand. */
const BY_HAND =
    /enter (this|the) (key|code|secret|text)|set ?up key|secret key|manual(ly)?|can.?t scan|trouble scanning|unable to scan|clave|introduc\w+ (esta|el) c[oó]digo|manualmente|cl[ée] secr|saisir|manuell|Schl[üu]ssel|chave|chiave|密钥|手動/i;

/** How much of a page's text is read for the words above. */
const TEXT_MOST = 60_000;

export function looksLikeTotpSetup(root: Node, hasCodeBox: boolean): boolean {
    const text = (root.textContent ?? "").slice(0, TEXT_MOST);
    const qr = QR.test(text);
    if (AUTHENTICATOR.test(text)) return qr || hasCodeBox || BY_HAND.test(text);
    return qr && hasCodeBox;
}

/** A square at least this wide could be a QR; a logo or an icon is smaller. */
const SIDE_LEAST = 64;
export const PICTURES_MOST = 8;
const LOOKED_AT_MOST = 600;

export interface Candidate {
    readonly element: Element;
    readonly kind: "img" | "canvas" | "svg" | "background";
    /** The address of an `img` or a background, empty otherwise. */
    readonly src: string;
}

/** Whether a size, where one is known at all, is large and square enough. */
function squarish(width: number, height: number): boolean {
    if (width === 0 && height === 0) return true;
    const small = Math.min(width, height);
    return small >= SIDE_LEAST && Math.max(width, height) <= small * 1.35;
}

function sizeOf(element: Element): [number, number] {
    const box = element.getBoundingClientRect();
    if (box.width || box.height) return [box.width, box.height];
    const read = (name: string): number => Number.parseFloat(element.getAttribute(name) ?? "") || 0;
    return [read("width"), read("height")];
}

/** Whether a candidate calls itself the QR. */
function saysQr({ element, src }: Candidate): boolean {
    const words = [
        element.getAttribute("alt"),
        element.getAttribute("class"),
        element.id,
        element.parentElement?.getAttribute("class"),
        src.slice(0, 200)
    ].join(" ");
    return /qr|otp|authenticator|mfa|2fa/i.test(words);
}

/** The pictures that could be the QR, the ones that say so first. */
export function qrCandidates(root: ParentNode): Candidate[] {
    const found: Candidate[] = [];
    for (const element of root.querySelectorAll("img, canvas, svg")) {
        if (element.parentElement?.closest("svg")) continue;
        const kind = element.localName as "img" | "canvas" | "svg";
        const image = element as HTMLImageElement;
        const src = kind === "img" ? image.currentSrc || image.src : "";
        if (kind === "img" && !src) continue;
        if (!squarish(...sizeOf(element))) continue;
        // A drawing with no shapes to speak of is an icon, whatever its size.
        if (kind === "svg" && !element.querySelector("path, rect")) continue;
        found.push({ element, kind, src });
    }
    let looked = 0;
    for (const element of root.querySelectorAll("div, span, figure, i")) {
        if (++looked > LOOKED_AT_MOST) break;
        const named = /qr/i.test(
            `${element.id} ${element.getAttribute("class") ?? ""} ${element.getAttribute("aria-label") ?? ""}`
        );
        if (!named && (element.childElementCount > 0 || element.textContent?.trim())) continue;
        const image = getComputedStyle(element).backgroundImage;
        const src = /url\((["']?)(.*?)\1\)/.exec(image)?.[2];
        if (!src || !squarish(...sizeOf(element))) continue;
        found.push({
            element,
            kind: "background",
            src: new URL(src, element.ownerDocument.baseURI).href
        });
    }
    return found
        .sort((a, b) => Number(saysQr(b)) - Number(saysQr(a)))
        .slice(0, PICTURES_MOST);
}

/** A key as text, when it is shaped like one: groups of four, or one run with a digit. */
function asKey(value: string): string | null {
    const trimmed = value.trim();
    if (trimmed.length > 200) return null;
    const grouped = /^[A-Za-z2-7]{4}([ -][A-Za-z2-7]{4}){3,}([ -][A-Za-z2-7]{1,4})?$/.test(trimmed);
    const run = /^([A-Z2-7]{16,}|[a-z2-7]{16,})$/.test(trimmed) && /[2-7]/.test(trimmed);
    return grouped || run ? cleanSecret(trimmed) : null;
}

/** The key or the whole link a setup page writes out, if it writes one. */
export function shownSecret(root: ParentNode & Node): string | null {
    const link = root.querySelector('a[href^="otpauth:" i]');
    if (link) return link.getAttribute("href");
    if (!BY_HAND.test((root.textContent ?? "").slice(0, TEXT_MOST))) return null;
    const boxes = "code, kbd, samp, pre, span, strong, b, p, div, td, input, textarea";
    let looked = 0;
    for (const element of root.querySelectorAll(boxes)) {
        if (++looked > LOOKED_AT_MOST * 4) break;
        const tag = element.localName;
        let value = "";
        if (tag === "input" || tag === "textarea") {
            const input = element as HTMLInputElement;
            if (input.readOnly) value = input.value;
        } else if (element.childElementCount === 0) value = element.textContent ?? "";
        if (value.trim().startsWith("otpauth://")) return value.trim();
        const key = value && asKey(value);
        if (key) return key;
    }
    return null;
}
