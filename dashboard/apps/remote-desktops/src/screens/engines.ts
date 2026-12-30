/**
 * The two remote desktop clients behind one small interface, so the session
 * screen draws one toolbar and one set of states for both:
 *
 * - RDP: IronRDP's web component (`@devolutions/iron-remote-desktop`) with its
 *   WebAssembly RDP backend, talking RDCleanPath to the desktop gateway.
 * - VNC: noVNC's RFB client, over the gateway's byte relay.
 *
 * Both are loaded only when a session opens: the RDP backend is several
 * megabytes, and the list of computers never pays for it.
 */

import type { RdpSettings } from "../model/session-options";
import { keyFor, type CapturedKey } from "./keyboard-capture";

export type Failure =
    | "unreachable"
    | "closed"
    | "notFound"
    | "refused"
    | "tls"
    | "securityLayer"
    | "stalled"
    | "lost"
    | "expired";

/** The failures that mean the computer was not reached from the server: worth a try from this device's app. */
export const OUT_OF_REACH: readonly Failure[] = ["unreachable", "closed", "notFound"];

/** A connect option the client loaded in this page cannot honor. */
export type Unavailable = "audio" | "keyboardLayout";

export interface Engine {
    ctrlAltDel(): void;
    /** One key, by `KeyboardEvent.code`: the on-screen keyboard and the desktop app's capture. */
    sendKey(key: CapturedKey): void;
    /** What was asked for at connect and this client could not do. */
    readonly unavailable: readonly Unavailable[];
    /** Text typed as characters, whatever the remote layout: a phone keyboard and Paste. */
    sendText(text: string): void;
    /** A mouse action at a point on the page, with the desktop drawn `zoom` times larger. */
    pointer(
        kind: "move" | "down" | "up",
        clientX: number,
        clientY: number,
        button: number,
        zoom: number
    ): void;
    /** A scroll at a point on the page; positive `dy` scrolls the content down. */
    wheel(clientX: number, clientY: number, dx: number, dy: number, zoom: number): void;
    /** Puts what the computer last copied on this device's clipboard. Call it inside the tap. */
    copy(): Promise<"copied" | "empty" | "failed">;
    /** The window changed size: ask the computer for that size. */
    resize(width: number, height: number): void;
    disconnect(): void;
}

/** A phone or tablet: no hover, a finger. */
export const coarsePointer = () =>
    typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;

/**
 * Writes text to the clipboard. iOS only allows it inside the tap that asked
 * for it, so nothing may be awaited before this; an older browser without the
 * async API gets the textarea and `execCommand("copy")` fallback.
 */
export async function writeClipboard(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // Fall through to the legacy path.
    }
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    try {
        return document.execCommand("copy");
    } catch {
        return false;
    } finally {
        field.remove();
    }
}

const mouseEvent = (kind: "move" | "down" | "up", x: number, y: number, button: number) =>
    new MouseEvent(`mouse${kind}`, {
        clientX: x,
        clientY: y,
        button,
        buttons: kind === "down" ? (button === 2 ? 2 : 1) : 0,
        bubbles: true,
        cancelable: true,
        composed: true
    });

const wheelEvent = (x: number, y: number, dx: number, dy: number) =>
    new WheelEvent("wheel", {
        clientX: x,
        clientY: y,
        deltaX: dx,
        deltaY: dy,
        deltaMode: 0,
        bubbles: true,
        cancelable: true,
        composed: true
    });

/** Keysym for one character (X11: Latin-1 as is, the rest as 0x01000000 + code point). */
const keysymOf = (char: string) => {
    const point = char.codePointAt(0) ?? 0;
    return point >= 0x20 && point <= 0xff ? point : 0x01000000 + point;
};

export interface EngineEvents {
    connected(): void;
    /**
     * The session is over: null when the person ended it or it ended cleanly.
     * `detail` is what the client itself said went wrong, for the screen to show.
     */
    ended(failure: Failure | null, detail?: string | null): void;
}

export interface EngineOptions {
    readonly container: HTMLElement;
    /** Absolute `ws(s)://` address of the gateway path. */
    readonly url: string;
    readonly token: string;
    readonly destination: string;
    readonly username: string;
    readonly password: string;
    readonly domain: string;
    readonly width: number;
    readonly height: number;
    /** The person's connect options; VNC reads only the clipboard. */
    readonly session: RdpSettings;
}

/** The gateway's address on the page's own origin. */
export function gatewayUrl(path: string, location: { protocol: string; host: string }): string {
    return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`;
}

interface IronError {
    kind(): number;
    backtrace?(): string;
    rdcleanpathDetails?():
        { wsaErrorCode?: number; tlsAlertCode?: number; httpStatusCode?: number } | undefined;
}

/**
 * What an IronRDP failure means to the person (`IronErrorKind`: 1 wrong
 * password, 2 logon failure, 3 access denied, 4 RDCleanPath, 5 proxy connect).
 */
export function rdpFailure(error: unknown): Failure {
    const iron = error as IronError | null;
    if (!iron || typeof iron.kind !== "function") return "lost";
    const kind = iron.kind();
    if (kind === 1 || kind === 2 || kind === 3) return "refused";
    if (kind === 4) {
        const details = iron.rdcleanpathDetails?.();
        if (details?.httpStatusCode === 403) return "expired";
        if (details?.tlsAlertCode !== undefined) return "tls";
        // The gateway reached the computer and the handshake failed with no
        // alert to report (see `handshakeStatus` in rdcleanpath.mjs).
        if (details?.httpStatusCode === 501) return "securityLayer";
        if (details?.httpStatusCode === 504) return "stalled";
        // The gateway's dial (`wsaCode` in rdcleanpath.mjs): something answered and
        // refused the port, or the name did not resolve - neither is a PC that is off.
        if (details?.wsaErrorCode === 10061) return "closed";
        if (details?.wsaErrorCode === 11001) return "notFound";
        return "unreachable";
    }
    if (kind === 5) return "unreachable";
    return "lost";
}

/**
 * What the RDP client said went wrong, in its own words (a server's
 * disconnect reason, a licensing or logon refusal), so the screen can show more
 * than "lost". Logged too. Null when it said nothing.
 */
export function rdpDetail(error: unknown): string | null {
    if (error === null || error === undefined) return null;
    const iron = error as IronError & { message?: unknown };
    let text: string | null = null;
    try {
        text =
            typeof iron.backtrace === "function"
                ? iron.backtrace()
                : typeof iron.message === "string"
                  ? iron.message
                  : String(error);
    } catch {
        text = null;
    }
    // The codes the gateway sent back, so the sentence on screen says which failure it was.
    let codes = "";
    try {
        const details =
            typeof iron.rdcleanpathDetails === "function" ? iron.rdcleanpathDetails() : undefined;
        const named = [
            details?.wsaErrorCode !== undefined ? `network ${details.wsaErrorCode}` : "",
            details?.httpStatusCode !== undefined ? `status ${details.httpStatusCode}` : "",
            details?.tlsAlertCode !== undefined ? `TLS alert ${details.tlsAlertCode}` : ""
        ].filter(Boolean);
        codes = named.length > 0 ? ` (${named.join(", ")})` : "";
    } catch {
        codes = "";
    }
    const line = `${text?.replace(/\s+/g, " ").trim() ?? ""}${codes}`.trim();
    if (!line) return null;
    console.error("polaris: the remote desktop client ended:", line);
    return line.length > 300 ? `${line.slice(0, 299)}...` : line;
}

/**
 * The events, answered once: Disconnect ends the session on the screen at once,
 * so a client that froze, and never reports its own end, cannot hold the screen
 * on a dead desktop with a button that does nothing.
 */
export function endingOnce(events: EngineEvents): EngineEvents {
    let over = false;
    return {
        ...events,
        ended: (...args: Parameters<EngineEvents["ended"]>) => {
            if (over) return;
            over = true;
            events.ended(...args);
        }
    };
}

export async function openRdp(options: EngineOptions, given: EngineEvents): Promise<Engine> {
    const events = endingOnce(given);
    const [rdp] = await Promise.all([
        import("@devolutions/iron-remote-desktop-rdp"),
        import("@devolutions/iron-remote-desktop")
    ]);
    const { Backend, init, displayControl } = rdp;
    // Not every IronRDP build has a sound channel or a layout setting: use them only when this one does.
    const optional = rdp as unknown as Record<string, unknown>;
    await init("WARN");
    const element = document.createElement("iron-remote-desktop") as HTMLElement & {
        module: unknown;
    };
    element.setAttribute("scale", "fit");
    element.setAttribute("flexcenter", "true");
    element.style.width = "100%";
    element.style.height = "100%";
    element.module = Backend;
    type UserInteraction = import("@devolutions/iron-remote-desktop").UserInteraction;
    const ready = new Promise<UserInteraction>((resolve) => {
        element.addEventListener(
            "ready",
            (event) =>
                resolve(
                    (event as CustomEvent<{ irgUserInteraction: UserInteraction }>).detail
                        .irgUserInteraction
                ),
            {
                once: true
            }
        );
    });
    options.container.appendChild(element);
    const ui = await ready;
    let ending = false;
    ui.setEnableClipboard(options.session.clipboard);
    ui.setEnableAutoClipboard(options.session.clipboard);
    const unavailable: Unavailable[] = [];
    let builder = ui
        .configBuilder()
        .withDestination(options.destination)
        .withProxyAddress(options.url)
        .withAuthToken(options.token)
        .withUsername(options.username)
        .withPassword(options.password)
        .withServerDomain(options.domain)
        .withDesktopSize({ width: options.width, height: options.height })
        .withExtension(displayControl(true));
    const extend = builder as unknown as Record<string, unknown>;
    if (options.session.audioGain !== null) {
        const audio = optional.audioPlayback;
        if (typeof audio === "function")
            builder = builder.withExtension(
                (audio as (gain: number) => never)(options.session.audioGain)
            );
        else unavailable.push("audio");
    }
    if (options.session.keyboardLayout !== 0) {
        const layout = optional.keyboardLayout;
        if (typeof layout === "function")
            builder = builder.withExtension(
                (layout as (id: number) => never)(options.session.keyboardLayout)
            );
        else if (typeof extend.withKeyboardLayout === "function")
            builder = (extend.withKeyboardLayout as (id: number) => typeof builder).call(
                builder,
                options.session.keyboardLayout
            );
        else unavailable.push("keyboardLayout");
    }
    try {
        const session = await ui.connect(builder.build());
        ui.setVisibility(true);
        events.connected();
        void session.run().then(
            () => events.ended(null),
            (error: unknown) =>
                ending ? events.ended(null) : events.ended(rdpFailure(error), rdpDetail(error))
        );
    } catch (error) {
        element.remove();
        events.ended(rdpFailure(error), rdpDetail(error));
        return {
            ctrlAltDel() {},
            sendKey() {},
            sendText() {},
            pointer() {},
            wheel() {},
            copy: async () => "empty",
            unavailable,
            resize() {},
            disconnect() {}
        };
    }
    const target = () => element.shadowRoot?.querySelector("canvas") ?? element;
    /*
     * The component listens for keys on the window and forwards one only while
     * it is `document.activeElement`. A key from the toolbar or the phone
     * keyboard arrives while a button or the hidden field has focus, so for that
     * one synchronous dispatch the document reports the component as focused,
     * and the real getter is back before anything else runs.
     */
    const asFocused = (run: () => void) => {
        Object.defineProperty(document, "activeElement", {
            configurable: true,
            get: () => element
        });
        try {
            run();
        } finally {
            delete (document as unknown as Record<string, unknown>).activeElement;
        }
    };
    const key = (down: boolean, code: string, name: string) =>
        target().dispatchEvent(
            new KeyboardEvent(down ? "keydown" : "keyup", {
                code,
                key: name,
                bubbles: true,
                cancelable: true,
                composed: true
            })
        );
    // On a phone the clipboard is written only from the Copy button, inside the tap, which is all iOS allows.
    const manualClipboard = options.session.clipboard && coarsePointer();
    if (manualClipboard) ui.setEnableAutoClipboard(false);
    let pending = false;
    let saved = false;
    if (manualClipboard) ui.onClipboardRemoteUpdateCallback(() => (pending = true));
    return {
        ctrlAltDel: () => ui.ctrlAltDel(),
        sendKey: (captured) => {
            const known = keyFor(captured.code);
            if (known) asFocused(() => key(captured.down, captured.code, known.key));
        },
        sendText: (text) =>
            asFocused(() => {
                for (const char of Array.from(text)) {
                    if (char === "\n") {
                        key(true, "Enter", "Enter");
                        key(false, "Enter", "Enter");
                        continue;
                    }
                    // Unicode mode sends the character itself, not a key the remote layout would reinterpret.
                    ui.setKeyboardUnicodeMode(true);
                    key(true, "", char);
                    key(false, "", char);
                    ui.setKeyboardUnicodeMode(false);
                }
            }),
        // The component maps a page point to the desktop from the canvas's drawn box, so zoom needs no correction.
        pointer: (kind, x, y, button) => target().dispatchEvent(mouseEvent(kind, x, y, button)),
        wheel: (x, y, dx, dy) => target().dispatchEvent(wheelEvent(x, y, dx, dy)),
        copy: async () => {
            if (!options.session.clipboard) return "empty";
            if (!manualClipboard || !pending) return saved || !manualClipboard ? "copied" : "empty";
            try {
                // Starts the clipboard write before its first await, so it still counts as part of the tap.
                await ui.saveRemoteClipboardData();
                pending = false;
                saved = true;
                return "copied";
            } catch {
                return "failed";
            }
        },
        unavailable,
        resize: (width, height) => ui.resize(width, height),
        disconnect: () => {
            ending = true;
            try {
                ui.shutdown();
            } catch (error) {
                console.error("polaris: the remote desktop client did not shut down:", error);
            }
            events.ended(null);
        }
    };
}

export async function openVnc(options: EngineOptions, given: EngineEvents): Promise<Engine> {
    const events = endingOnce(given);
    const { default: RFB } = await import("@novnc/novnc");
    const rfb = new RFB(options.container, options.url, {
        wsProtocols: [options.token],
        credentials: { username: options.username, password: options.password }
    });
    rfb.scaleViewport = true;
    rfb.resizeSession = true;
    // A tap would focus the canvas and close the phone keyboard that is typing into the hidden field.
    rfb.focusOnClick = !coarsePointer();
    let connected = false;
    let ending = false;
    let refused = false;
    rfb.addEventListener("connect", () => {
        connected = true;
        events.connected();
    });
    rfb.addEventListener("securityfailure", () => {
        refused = true;
    });
    rfb.addEventListener("credentialsrequired", () => {
        // A password was asked for and none is held: that is a refused sign-in.
        refused = true;
        rfb.disconnect();
    });
    const clipboard = options.session.clipboard;
    let lastText = "";
    if (clipboard) {
        rfb.addEventListener("clipboard", (event: Event) => {
            lastText = (event as CustomEvent<{ text: string }>).detail.text;
            // A phone refuses a write outside a tap; there the Copy button writes it.
            if (!coarsePointer()) void navigator.clipboard?.writeText(lastText).catch(() => {});
        });
    }
    rfb.addEventListener("disconnect", (event: Event) => {
        const clean = (event as CustomEvent<{ clean: boolean }>).detail.clean;
        if (ending) return events.ended(null);
        if (refused) return events.ended("refused");
        if (!connected) return events.ended("unreachable");
        events.ended(clean ? null : "lost");
    });
    // What the person copied on this device goes over when they come back to the window.
    const paste = () => {
        void navigator.clipboard
            ?.readText()
            .then((text) => text && rfb.clipboardPasteFrom(text))
            .catch(() => {});
    };
    if (clipboard && !coarsePointer()) window.addEventListener("focus", paste);
    const canvas = () => options.container.querySelector("canvas");
    // noVNC maps a page point through the canvas box without the zoom transform: undo it around the box's corner.
    const unzoomed = (x: number, y: number, zoom: number) => {
        const box = canvas()?.getBoundingClientRect();
        if (!box || zoom === 1) return { x, y };
        return { x: box.left + (x - box.left) / zoom, y: box.top + (y - box.top) / zoom };
    };
    return {
        ctrlAltDel: () => rfb.sendCtrlAltDel(),
        sendKey: (key) => {
            const known = keyFor(key.code);
            if (known) rfb.sendKey(known.keysym, key.code, key.down);
        },
        sendText: (text) => {
            for (const char of Array.from(text)) {
                if (char === "\n") {
                    rfb.sendKey(0xff0d, "Enter");
                    continue;
                }
                rfb.sendKey(keysymOf(char), null);
            }
        },
        pointer: (kind, x, y, button, zoom) => {
            const at = unzoomed(x, y, zoom);
            canvas()?.dispatchEvent(mouseEvent(kind, at.x, at.y, button));
        },
        wheel: (x, y, dx, dy, zoom) => {
            const at = unzoomed(x, y, zoom);
            canvas()?.dispatchEvent(wheelEvent(at.x, at.y, dx, dy));
        },
        copy: async () => {
            if (!clipboard || !lastText) return "empty";
            return (await writeClipboard(lastText)) ? "copied" : "failed";
        },
        // VNC has no sound or layout to ask for; the dialog says so.
        unavailable: [],
        // noVNC follows its container and asks the computer to match (`resizeSession`).
        resize: () => {},
        disconnect: () => {
            ending = true;
            window.removeEventListener("focus", paste);
            try {
                rfb.disconnect();
            } catch (error) {
                console.error("polaris: the remote desktop client did not disconnect:", error);
            }
            events.ended(null);
        }
    };
}
