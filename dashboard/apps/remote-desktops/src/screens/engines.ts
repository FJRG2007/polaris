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

export type Failure = "unreachable" | "refused" | "tls" | "lost" | "expired";

/** A connect option the client loaded in this page cannot honor. */
export type Unavailable = "audio" | "keyboardLayout";

export interface Engine {
    ctrlAltDel(): void;
    /** One key, by `KeyboardEvent.code`: the on-screen keyboard and the desktop app's capture. */
    sendKey(key: CapturedKey): void;
    /** What was asked for at connect and this client could not do. */
    readonly unavailable: readonly Unavailable[];
    /** The window changed size: ask the computer for that size. */
    resize(width: number, height: number): void;
    disconnect(): void;
}

export interface EngineEvents {
    connected(): void;
    /** The session is over: null when the person ended it or it ended cleanly. */
    ended(failure: Failure | null): void;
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
    rdcleanpathDetails?(): { wsaErrorCode?: number; tlsAlertCode?: number; httpStatusCode?: number } | undefined;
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
        return "unreachable";
    }
    if (kind === 5) return "unreachable";
    return "lost";
}

export async function openRdp(options: EngineOptions, events: EngineEvents): Promise<Engine> {
    const [rdp] = await Promise.all([import("@devolutions/iron-remote-desktop-rdp"), import("@devolutions/iron-remote-desktop")]);
    const { Backend, init, displayControl } = rdp;
    // Not every IronRDP build has a sound channel or a layout setting: use them only when this one does.
    const optional = rdp as unknown as Record<string, unknown>;
    await init("WARN");
    const element = document.createElement("iron-remote-desktop") as HTMLElement & { module: unknown };
    element.setAttribute("scale", "fit");
    element.setAttribute("flexcenter", "true");
    element.style.width = "100%";
    element.style.height = "100%";
    element.module = Backend;
    type UserInteraction = import("@devolutions/iron-remote-desktop").UserInteraction;
    const ready = new Promise<UserInteraction>((resolve) => {
        element.addEventListener("ready", (event) => resolve((event as CustomEvent<{ irgUserInteraction: UserInteraction }>).detail.irgUserInteraction), {
            once: true
        });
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
        if (typeof audio === "function") builder = builder.withExtension((audio as (gain: number) => never)(options.session.audioGain));
        else unavailable.push("audio");
    }
    if (options.session.keyboardLayout !== 0) {
        const layout = optional.keyboardLayout;
        if (typeof layout === "function") builder = builder.withExtension((layout as (id: number) => never)(options.session.keyboardLayout));
        else if (typeof extend.withKeyboardLayout === "function") builder = (extend.withKeyboardLayout as (id: number) => typeof builder).call(builder, options.session.keyboardLayout);
        else unavailable.push("keyboardLayout");
    }
    try {
        const session = await ui.connect(builder.build());
        ui.setVisibility(true);
        events.connected();
        void session.run().then(
            () => events.ended(null),
            (error: unknown) => events.ended(ending ? null : rdpFailure(error))
        );
    } catch (error) {
        element.remove();
        events.ended(rdpFailure(error));
        return { ctrlAltDel() {}, sendKey() {}, unavailable, resize() {}, disconnect() {} };
    }
    // The component reads keys from its own canvas: hand it the same events a keyboard would.
    const target = () => element.shadowRoot?.querySelector("canvas") ?? element;
    return {
        ctrlAltDel: () => ui.ctrlAltDel(),
        sendKey: (key) => {
            const known = keyFor(key.code);
            if (!known) return;
            target().dispatchEvent(new KeyboardEvent(key.down ? "keydown" : "keyup", { code: key.code, key: known.key, bubbles: true, cancelable: true, composed: true }));
        },
        unavailable,
        resize: (width, height) => ui.resize(width, height),
        disconnect: () => {
            ending = true;
            ui.shutdown();
        }
    };
}

export async function openVnc(options: EngineOptions, events: EngineEvents): Promise<Engine> {
    const { default: RFB } = await import("@novnc/novnc");
    const rfb = new RFB(options.container, options.url, {
        wsProtocols: [options.token],
        credentials: { username: options.username, password: options.password }
    });
    rfb.scaleViewport = true;
    rfb.resizeSession = true;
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
    if (clipboard) {
        rfb.addEventListener("clipboard", (event: Event) => {
            const text = (event as CustomEvent<{ text: string }>).detail.text;
            void navigator.clipboard?.writeText(text).catch(() => {});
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
    if (clipboard) window.addEventListener("focus", paste);
    return {
        ctrlAltDel: () => rfb.sendCtrlAltDel(),
        sendKey: (key) => {
            const known = keyFor(key.code);
            if (known) rfb.sendKey(known.keysym, key.code, key.down);
        },
        // VNC has no sound or layout to ask for; the dialog says so.
        unavailable: [],
        // noVNC follows its container and asks the computer to match (`resizeSession`).
        resize: () => {},
        disconnect: () => {
            ending = true;
            window.removeEventListener("focus", paste);
            rfb.disconnect();
        }
    };
}
