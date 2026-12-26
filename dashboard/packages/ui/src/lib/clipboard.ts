/**
 * Reading the clipboard for a menu's Paste, and whether it can be read at all.
 *
 * A Paste row in a menu is not the paste keys: the browser hands a page the
 * clipboard only when it asks inside the press, and may refuse it. This reads
 * what a paste event would carry - the text, HTML and pictures - and says why
 * when it cannot, so the menu can name the keys that always work instead of
 * doing nothing. Shared by the dashboard's menus and the document editor, which
 * cannot import the dashboard. Browser-only; nothing here touches the page.
 */

/** What is on the clipboard: the text, HTML when there is some, and pictures. */
export interface ClipboardContents {
    readonly text: string;
    readonly html: string | null;
    /** Pictures on the clipboard (a screenshot, a copied image), as a paste event carries them. */
    readonly files: readonly File[];
}

/** Why the clipboard could not be read: the browser or app said no, or has no way to ask. */
export type ClipboardRefusal = "denied" | "unsupported";

export type ClipboardRead =
    | { readonly ok: true; readonly contents: ClipboardContents }
    | { readonly ok: false; readonly reason: ClipboardRefusal };

function refusalOf(error: unknown): ClipboardRefusal {
    return (error as { name?: unknown } | null)?.name === "NotAllowedError" ? "denied" : "unsupported";
}

/** "image.png" for a picture the clipboard gives no name. */
function pictureName(type: string): string {
    const extension = type.split("/")[1]?.split(/[+;]/)[0] || "png";
    return `image.${extension === "jpeg" ? "jpg" : extension}`;
}

async function clipboardItems(items: readonly ClipboardItem[]): Promise<ClipboardContents> {
    let text = "";
    let html: string | null = null;
    const files: File[] = [];
    for (const item of items) {
        if (!html && item.types.includes("text/html")) html = await (await item.getType("text/html")).text();
        if (!text && item.types.includes("text/plain")) text = await (await item.getType("text/plain")).text();
        const picture = item.types.find((type) => type.startsWith("image/"));
        if (picture) {
            const blob = await item.getType(picture);
            files.push(new File([blob], pictureName(picture), { type: picture }));
        }
    }
    return { text, html, files };
}

/**
 * Reads everything a paste would carry: `clipboard.read()` first, for HTML and
 * pictures; `readText()` where that is missing or failed (older Firefox reads
 * text only); `fallbackText` last, for a host with a clipboard of its own (the
 * desktop app) where the page is refused it altogether - a page on a plain-http
 * address has no clipboard API at all.
 */
export async function readClipboard(
    fallbackText?: () => Promise<string | null | undefined> | undefined
): Promise<ClipboardRead> {
    let reason: ClipboardRefusal = "unsupported";
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (typeof clipboard?.read === "function") {
        try {
            return { ok: true, contents: await clipboardItems(await clipboard.read()) };
        } catch (error) {
            reason = refusalOf(error);
        }
    }
    // Not again after a refusal: the same permission answers both, and Firefox
    // and Safari would show the person their paste prompt a second time.
    if (reason !== "denied" && typeof clipboard?.readText === "function") {
        try {
            return { ok: true, contents: { text: await clipboard.readText(), html: null, files: [] } };
        } catch (error) {
            reason = refusalOf(error);
        }
    }
    let text: string | null | undefined = null;
    try {
        text = await fallbackText?.();
    } catch {
        text = null;
    }
    if (typeof text === "string") return { ok: true, contents: { text, html: null, files: [] } };
    return { ok: false, reason };
}

/** The paste keys here, for a hint that names them: "Cmd+V" on Apple devices. */
export function pasteKeys(): string {
    if (typeof navigator === "undefined") return "Ctrl+V";
    return /Mac|iPhone|iPad/.test(navigator.userAgent) ? "Cmd+V" : "Ctrl+V";
}

/**
 * Tells `onChange` whether a menu can never read the clipboard here: no
 * clipboard API (a plain-http address, an old browser), or the person refused
 * it for good. A browser that can only be asked by trying counts as readable.
 * Returns the function that stops listening.
 */
export function watchClipboardBlocked(onChange: (blocked: boolean) => void): () => void {
    if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
        onChange(true);
        return () => undefined;
    }
    let status: PermissionStatus | null = null;
    let stopped = false;
    const read = () => status && onChange(status.state === "denied");
    navigator.permissions
        ?.query({ name: "clipboard-read" as PermissionName })
        .then((answer) => {
            if (stopped) return;
            status = answer;
            read();
            answer.addEventListener("change", read);
        })
        .catch(() => undefined);
    return () => {
        stopped = true;
        status?.removeEventListener("change", read);
    };
}

/*
 * Writing the clipboard, on every browser Polaris is opened in.
 *
 * Safari (every browser on an iPhone is Safari underneath) lets a page write the
 * clipboard only while the tap that asked for it is still being handled: one
 * `await` before the write and the write is refused. A value that has to be
 * fetched first therefore goes in as a promise inside a ClipboardItem, which
 * Safari accepts during the tap and fills in when the promise settles. A page on
 * a plain-http address has no clipboard API at all, so the hidden-textarea copy
 * comes next, and when even that is refused the value is handed to whoever
 * listens with `onManualCopy` - the dashboard shows it selected in a dialog, to
 * be copied by hand. Every copy in Polaris goes through `copyText`; a guard test
 * fails on a direct `navigator.clipboard.writeText` anywhere else.
 */

export interface CopyTextOptions {
    /** A host clipboard of its own (the desktop app), tried before giving up. */
    readonly fallback?: (text: string) => Promise<boolean> | boolean;
    /** Skip the copy-it-by-hand dialog when every write fails. */
    readonly silent?: boolean;
}

/** How long a clipboard write may stay unanswered before it counts as refused. */
export const WRITE_TIMEOUT_MS = 1500;

/** Set once a write went unanswered: the next tap copies before asking again. */
let writeUnanswered = false;

type ManualCopyListener = (text: string) => void;
const manualCopyListeners = new Set<ManualCopyListener>();

/**
 * Called with the value when no way of writing the clipboard worked, so it can
 * be shown selected for the person to copy by hand. Returns the unsubscribe.
 */
export function onManualCopy(listener: ManualCopyListener): () => void {
    manualCopyListeners.add(listener);
    return () => void manualCopyListeners.delete(listener);
}

function clipboardApi(): Clipboard | undefined {
    return typeof navigator === "undefined" ? undefined : navigator.clipboard;
}

function isPromiseLike(value: unknown): value is PromiseLike<string> {
    return typeof (value as { then?: unknown } | null)?.then === "function";
}

/**
 * The copy that works without the clipboard API: select the text in a hidden
 * textarea and ask for the copy command. iOS selects only an editable node
 * through a range, hence contentEditable plus setSelectionRange, and readOnly
 * keeps the keyboard from opening. The node is removed before this returns, so
 * a copied secret is never left in the page.
 *
 * Inside an open dialog the node goes into that dialog: its focus trap pulls
 * focus back from anything outside it the moment it is focused, the selection
 * goes with it, and the copy command then copies nothing (BUG-0345). If focus
 * still does not land on the node, nothing is claimed as copied.
 */
export function copyWithSelection(text: string): boolean {
    if (typeof document === "undefined" || !document.body) return false;
    const field = document.createElement("textarea");
    field.value = text;
    field.readOnly = true;
    field.contentEditable = "true";
    field.setAttribute("aria-hidden", "true");
    field.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0;font-size:16px;";
    const active = document.activeElement as HTMLElement | null;
    const selection = document.getSelection();
    const saved = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    const trap = active?.closest?.<HTMLElement>('[role="dialog"],[role="alertdialog"]');
    (trap ?? document.body).appendChild(field);
    try {
        field.focus({ preventScroll: true });
        if (document.activeElement !== field) return false;
        field.select();
        field.setSelectionRange(0, text.length);
        return typeof document.execCommand === "function" && document.execCommand("copy");
    } catch {
        return false;
    } finally {
        field.value = "";
        field.remove();
        if (saved && selection) {
            selection.removeAllRanges();
            selection.addRange(saved);
        }
        active?.focus?.({ preventScroll: true });
    }
}

/**
 * `written`, or a refusal once `WRITE_TIMEOUT_MS` passes after `ready` settles:
 * a write the browser never answers would otherwise leave the tap with no check
 * mark and no copy-by-hand dialog.
 */
function answered(written: Promise<void>, ready: PromiseLike<unknown> = Promise.resolve()): Promise<void> {
    return new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        const start = () => {
            if (!settled) timer = setTimeout(() => {
                    writeUnanswered = true;
                    reject(new Error("The clipboard did not answer."));
                }, WRITE_TIMEOUT_MS);
        };
        ready.then(start, start);
        const done = () => {
            settled = true;
            clearTimeout(timer);
        };
        written.then(
            () => (done(), resolve()),
            (error: unknown) => (done(), reject(error))
        );
    });
}

async function lastResorts(text: string, options: CopyTextOptions | undefined): Promise<boolean> {
    if (copyWithSelection(text)) return true;
    try {
        if (options?.fallback && (await options.fallback(text))) return true;
    } catch {
        /* the host clipboard refused too */
    }
    if (!options?.silent) for (const listener of manualCopyListeners) listener(text);
    return false;
}

/**
 * Writes `value` to the clipboard and says whether it really got there. Call it
 * straight from the click or key handler, with no `await` before it; pass a
 * value that still has to be fetched as a promise, never await it first. Never
 * rejects: false means nothing was copied and the manual-copy dialog has the
 * value (unless `silent`).
 */
export function copyText(value: string | PromiseLike<string>, options?: CopyTextOptions): Promise<boolean> {
    const clipboard = clipboardApi();
    // A plain value takes the same ClipboardItem write as a fetched one. On an
    // iPhone that write copied a 2FA code while `writeText` of a password, from
    // the same screen and the same tap, copied nothing (BUG-0451); `writeText`
    // stays as the fallback for a browser without ClipboardItem or that refuses it.
    const viaItem = typeof clipboard?.write === "function" && typeof ClipboardItem !== "undefined";
    if (isPromiseLike(value) || viaItem) {
        const text = Promise.resolve(value);
        // The write has to start now, inside the gesture, with the text to come.
        if (typeof clipboard?.write === "function" && typeof ClipboardItem !== "undefined") {
            let written: Promise<void>;
            try {
                const blob = text.then((resolved) => new Blob([resolved], { type: "text/plain" }));
                // Observed here so a refused write plus a failed fetch is no unhandled rejection.
                blob.catch(() => undefined);
                written = clipboard.write([new ClipboardItem({ "text/plain": blob })]);
            } catch (error) {
                written = Promise.reject(error);
            }
            return answered(written, text).then(
                () => true,
                () =>
                    text.then(
                        (resolved) => copyResolved(resolved, options),
                        () => false
                    )
            );
        }
        return text.then(
            (resolved) => copyResolved(resolved, options),
            () => false
        );
    }
    return copyResolved(value, options);
}

function copyResolved(text: string, options: CopyTextOptions | undefined): Promise<boolean> {
    const clipboard = clipboardApi();
    if (typeof clipboard?.writeText !== "function") return lastResorts(text, options);
    // By the time a timeout fires the tap is over and the selection copy is
    // refused, so where writes go unanswered it has to run first.
    if (writeUnanswered && copyWithSelection(text)) return Promise.resolve(true);
    let written: Promise<void>;
    try {
        written = clipboard.writeText(text);
    } catch (error) {
        written = Promise.reject(error);
    }
    return answered(written).then(
        () => true,
        () => lastResorts(text, options)
    );
}

/**
 * `copyText` shaped like `navigator.clipboard.writeText`: resolves when copied,
 * rejects when not, for a caller written around `.then(done, failed)`.
 */
export async function writeClipboardText(value: string | PromiseLike<string>, options?: CopyTextOptions): Promise<void> {
    if (!(await copyText(value, options))) throw new Error("The clipboard refused the copy.");
}
