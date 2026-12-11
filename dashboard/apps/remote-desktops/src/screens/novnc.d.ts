// noVNC ships no types; this is the part of RFB the session screen uses
// (https://github.com/novnc/noVNC/blob/master/docs/API.md).
declare module "@novnc/novnc" {
    export default class RFB extends EventTarget {
        constructor(
            target: HTMLElement,
            url: string,
            options?: {
                wsProtocols?: string[];
                credentials?: { username?: string; password?: string; target?: string };
                shared?: boolean;
            }
        );
        scaleViewport: boolean;
        resizeSession: boolean;
        focusOnClick: boolean;
        disconnect(): void;
        sendCtrlAltDel(): void;
        sendKey(keysym: number, code: string | null, down?: boolean): void;
        clipboardPasteFrom(text: string): void;
        sendCredentials(credentials: { username?: string; password?: string }): void;
    }
}
