/**
 * The page's half of saving a two-factor setup: looking for one, asking, and
 * typing the first code into the box that confirms it.
 *
 * The key goes to the worker once and never comes back; what comes back is a
 * name to show and, after a click on Save, the current code. Nothing is saved
 * without that click.
 */

import type { Words } from "@/lib/words";
import { waitForVault } from "@/lib/wait-for-vault";
import { askBackground, type Reply, type TotpSetupOffer } from "@/lib/messages";
import { looksLikeTotpSetup, qrCandidates, shownSecret, type Candidate } from "@/lib/totp-page";

export interface TotpHost {
    readonly t: Words;
    ourHost(): HTMLElement;
    action(label: string, onPress: () => void, primary?: boolean): HTMLButtonElement;
    /** The one-time code boxes on the page as it is now. */
    codeBoxes(): readonly HTMLInputElement[];
    putCode(boxes: readonly HTMLInputElement[], code: string): void;
    /** The login the form was carrying went into the item with the code. */
    loginSaved(): void;
}

/** A burst of changes is one look. */
const SETTLE_MS = 600;
/** The largest side a drawn picture is handed over at. */
const SIDE_MOST = 1024;
const MARGIN = 24;

/** A candidate as a `data:` picture, or its address when the page may not read its pixels. */
async function pictureOf({ element, kind, src }: Candidate): Promise<string | null> {
    if (src.startsWith("data:") && !src.startsWith("data:image/svg")) return src;
    try {
        let source: CanvasImageSource;
        let width: number;
        let height: number;
        if (kind === "canvas") {
            source = element as HTMLCanvasElement;
            ({ width, height } = element as HTMLCanvasElement);
        } else {
            const image = new Image();
            if (kind === "svg") {
                const copy = element.cloneNode(true) as SVGElement;
                const box = element.getBoundingClientRect();
                copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
                copy.setAttribute("width", String(Math.max(256, box.width)));
                copy.setAttribute("height", String(Math.max(256, box.height)));
                copy.style.color = getComputedStyle(element).color;
                const markup = new XMLSerializer().serializeToString(copy);
                image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
            } else image.src = src;
            await image.decode();
            source = image;
            width = image.naturalWidth || SIDE_MOST / 2;
            height = image.naturalHeight || SIDE_MOST / 2;
        }
        const scale = Math.min(1, SIDE_MOST / Math.max(width, height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * scale) + MARGIN * 2;
        canvas.height = Math.round(height * scale) + MARGIN * 2;
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(
            source,
            MARGIN,
            MARGIN,
            canvas.width - MARGIN * 2,
            canvas.height - MARGIN * 2
        );
        return canvas.toDataURL("image/png");
    } catch {
        // A picture from another origin: the worker fetches it instead.
        return /^(https?:|data:)/i.test(src) ? src : null;
    }
}

const setupOf = (reply: Reply): TotpSetupOffer | null =>
    reply.ok && "setup" in reply ? reply.setup : null;

export function watchTotpSetup(host: TotpHost): { look(): void } {
    const { t } = host;
    let timer: number | null = null;
    let shown: HTMLElement | null = null;
    let stopWaiting = (): void => {};
    /** What was already handed over, so a page that keeps changing is not re-read. */
    const sent = new Set<string>();
    const drawn = new WeakMap<Element, string>();

    const close = (): void => {
        stopWaiting();
        shown?.remove();
        shown = null;
    };

    const line = (text: string, muted = false): HTMLParagraphElement => {
        const paragraph = document.createElement("p");
        paragraph.style.cssText = `margin:0 0 8px;overflow-wrap:anywhere;${muted ? "color:hsl(222 10% 66%);" : "font-weight:600;"}`;
        paragraph.textContent = text;
        return paragraph;
    };

    const draw = (offer: TotpSetupOffer): void => {
        close();
        const box = host.ourHost();
        shown = box;
        // At the top: the "save this login" bar has the bottom corner.
        box.style.cssText =
            "position:fixed;z-index:2147483647;right:16px;top:16px;width:320px;";
        const shadow = box.attachShadow({ mode: "closed" });
        const panel = document.createElement("div");
        panel.setAttribute("role", "group");
        // i18n-ignore the product's name
        panel.setAttribute("aria-label", "Polaris");
        panel.style.cssText =
            "border:1px solid hsl(225 10% 16%);border-radius:10px;padding:12px;background:hsl(225 11% 9%);color:hsl(220 14% 96%);font:13px/1.45 ui-sans-serif,system-ui,sans-serif;box-shadow:0 10px 30px rgb(0 0 0 / 0.45);";
        const row = document.createElement("div");
        row.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
        const dismiss = host.action(t("inline.notNow"), () => {
            void askBackground({ kind: "totpDismiss" });
            close();
        });
        const name = [offer.issuer, offer.account].filter(Boolean).join(" - ");
        const title = line(t("inline.totpSave", { name }));
        panel.append(title);

        const saved = (code: string | null): void => {
            title.textContent = t("inline.totpSaved");
            const boxes = host.codeBoxes();
            const empty = boxes.length > 0 && boxes.every((input) => input.value === "");
            if (code && empty) host.putCode(boxes, code);
            const rows = [host.action(t("generator.close"), close)];
            if (code && !empty) {
                title.after(line(code, true));
                if (boxes.length > 0) {
                    const fill = (): void => host.putCode(host.codeBoxes(), code);
                    rows.unshift(host.action(t("inline.totpFill"), fill, true));
                }
            }
            row.replaceChildren(...rows);
        };
        const save = (create: boolean): void => {
            void askBackground({ kind: "totpSave", create }).then((reply) => {
                if (!reply.ok || !("saved" in reply)) {
                    title.textContent = "error" in reply ? reply.error : t("errors.notSaved");
                    row.replaceChildren(host.action(t("generator.close"), close));
                    return;
                }
                if (reply.withLogin) host.loginSaved();
                saved(reply.code);
            });
        };

        if (offer.state !== "ready") {
            const locked = offer.state === "locked";
            panel.append(line(t(locked ? "inline.unlockToCheck" : "inline.connectToSave"), true));
            const unlock = (): void => void askBackground({ kind: "openUnlock" });
            row.append(
                host.action(t(locked ? "inline.unlock" : "inline.connect"), unlock, true),
                dismiss
            );
            stopWaiting = waitForVault(async () => {
                if (shown !== box) return true;
                if (!box.isConnected) document.body.append(box);
                const reply = await askBackground({ kind: "totpPending" });
                if (!reply.ok || !("setup" in reply)) return false;
                if (reply.setup && reply.setup.state !== "ready") return false;
                if (reply.setup) draw(reply.setup);
                else close();
                return true;
            });
        } else if (offer.target !== null) {
            const key = offer.replaces ? "inline.totpReplaces" : "inline.totpAddsTo";
            panel.append(line(t(key, { name: offer.target }), true));
            row.append(
                host.action(t(offer.replaces ? "inline.update" : "popup.save"), () => save(false), true),
                host.action(t("inline.totpNewItem"), () => save(true)),
                dismiss
            );
        } else {
            const key = offer.withLogin ? "inline.totpWithLogin" : "inline.totpAsNew";
            panel.append(line(t(key), true));
            row.append(host.action(t("popup.save"), () => save(true), true), dismiss);
        }
        panel.append(row);
        shadow.append(panel);
        document.body.append(box);
    };

    const read = async (): Promise<void> => {
        if (!document.body) return;
        if (!looksLikeTotpSetup(document.body, host.codeBoxes().length > 0)) return;
        const pictures: string[] = [];
        for (const candidate of qrCandidates(document)) {
            const inline = candidate.kind === "canvas" || candidate.kind === "svg";
            if (!inline && sent.has(candidate.src)) continue;
            const picture = await pictureOf(candidate);
            if (!picture) continue;
            if (inline) {
                // Keyed on what it shows now: one element is often redrawn.
                if (drawn.get(candidate.element) === picture) continue;
                drawn.set(candidate.element, picture);
            } else sent.add(candidate.src);
            pictures.push(picture);
        }
        const secret = shownSecret(document.body);
        const fresh = secret !== null && !sent.has(secret);
        if (secret) sent.add(secret);
        if (pictures.length === 0 && !fresh) return;
        const offer = setupOf(await askBackground({ kind: "totpSeen", pictures, secret }));
        if (offer) draw(offer);
    };

    // What is waiting from before this load: a reload, or the unlock window.
    void askBackground({ kind: "totpPending" }).then((reply) => {
        const offer = setupOf(reply);
        if (offer && !shown) draw(offer);
    });

    return {
        look(): void {
            if (timer !== null) return;
            timer = window.setTimeout(() => {
                timer = null;
                void read().catch(() => undefined);
            }, SETTLE_MS);
        }
    };
}
