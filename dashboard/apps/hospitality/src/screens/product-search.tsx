"use client";

/**
 * The product search of the menu and of order taking: one field, the same
 * matching (`model/product-search`) and the same keys on both. "/" anywhere on
 * the screen puts the caret in it, Escape empties it, and a second Escape
 * leaves it. On the order, Enter on a product's exact code (typed, or scanned
 * into the field) puts it on the order; `useBarcodeScanner` catches a scanner
 * read with no field focused, and `CameraScanButton` reads one with the camera.
 */

import { ScanBarcode, X } from "lucide-react";
import { useHospitalityT } from "./i18n";
import { TOUCH } from "./touch";
import { useEffect, useRef, useState } from "react";
import { matchParts } from "../model/product-search";
import { NO_SCAN, scanKey, type ScanState } from "../model/scanner";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, SearchField, cn } from "@polaris/ui";

/** True while the person is typing somewhere else, or a dialog is over the screen. */
function typingElsewhere(target: EventTarget | null) {
    if (document.querySelector("[role=dialog][data-state=open]")) return true;
    const el = target instanceof HTMLElement ? target : null;
    return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export function ProductSearch(props: {
    value: string;
    onChange: (value: string) => void;
    className?: string;
    large?: boolean;
    /**
     * Enter in the field: true when it was taken (an exact code went on the
     * order), and the field empties for the next one. Otherwise Enter only
     * puts the phone's keyboard away.
     */
    onSubmit?: (value: string) => boolean;
    /** Beside the field, inside its row: the camera scan button. */
    children?: React.ReactNode;
}) {
    const t = useHospitalityT();
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
            if (typingElsewhere(event.target)) return;
            event.preventDefault();
            field.current?.focus();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    return (
        <div className={cn("flex min-w-0 gap-2", props.className)}>
        <div className="relative min-w-0 flex-1">
            <SearchField
                ref={field}
                value={props.value}
                onChange={(e) => props.onChange(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        // A code that went on the order leaves the caret here for the next scan.
                        if (props.onSubmit?.(props.value)) return props.onChange("");
                        // Otherwise Enter puts the phone's keyboard away, so the order below it is in view again.
                        field.current?.blur();
                        return;
                    }
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    if (props.value) props.onChange("");
                    else field.current?.blur();
                }}
                placeholder={t("search.placeholder")}
                aria-label={t("search.label")}
                aria-keyshortcuts="/"
                enterKeyHint="search"
                autoCapitalize="none"
                autoCorrect="off"
                maxLength={80}
                data-hosp-tap
                className={cn("pe-9", props.large && "h-12 pe-12 text-base")}
            />
            {props.value ? (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("absolute end-0.5 top-1/2 -translate-y-1/2", props.large ? "size-11" : "size-7")}
                    aria-label={t("search.clear")}
                    title={t("search.clear")}
                    onClick={() => {
                        props.onChange("");
                        field.current?.focus();
                    }}
                >
                    <X aria-hidden />
                </Button>
            ) : null}
        </div>
        {props.children}
        </div>
    );
}

/**
 * A key-wedge scanner (USB or Bluetooth, typing as a keyboard) read while no
 * field has the caret: its code arrives here instead of being lost. Keys typed
 * into a field or under an open dialog are never touched, and nothing is held
 * back while keys come in: only the Enter that ends a scan is kept from also
 * pressing whatever button had the focus (the last product tapped).
 */
export function useBarcodeScanner(onCode: (code: string) => void, enabled = true) {
    const latest = useRef(onCode);
    latest.current = onCode;
    useEffect(() => {
        if (!enabled) return;
        let state: ScanState = NO_SCAN;
        const onKey = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || typingElsewhere(event.target)) {
                state = NO_SCAN;
                return;
            }
            const next = scanKey(state, event.key, event.timeStamp || performance.now());
            state = next.state;
            if (next.code === null) return;
            event.preventDefault();
            event.stopPropagation();
            latest.current(next.code);
        };
        // Capture, so the Enter is caught before the focused button acts on it.
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [enabled]);
}

/** The 1D codes products carry, and the QR some labels use. */
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];

/** How often a camera frame is read. */
const SCAN_INTERVAL_MS = 250;

interface Detector {
    detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
interface DetectorClass {
    new (options: { formats: string[] }): Detector;
    getSupportedFormats?: () => Promise<string[]>;
}

/** The browser's own barcode reader, when it has one that reads product codes. */
async function barcodeDetector(): Promise<Detector | null> {
    const Detector = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
    if (!Detector || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;
    try {
        const supported = (await Detector.getSupportedFormats?.()) ?? FORMATS;
        const formats = FORMATS.filter((f) => supported.includes(f));
        if (!formats.some((f) => f.startsWith("ean") || f.startsWith("upc"))) return null;
        return new Detector({ formats });
    } catch {
        return null;
    }
}

/**
 * A product's barcode read with the camera, for a phone or tablet with no
 * scanner. Shown only where the browser reads barcodes itself (Chrome on
 * Android, among others); elsewhere there is no button rather than one that
 * cannot work.
 */
export function CameraScanButton(props: { onCode: (code: string) => void; large?: boolean }) {
    const t = useHospitalityT();
    const [detector, setDetector] = useState<Detector | null>(null);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        let live = true;
        void barcodeDetector().then((found) => live && setDetector(found));
        return () => {
            live = false;
        };
    }, []);
    if (!detector) return null;
    return (
        <>
            <Button
                type="button"
                variant="outline"
                size="icon"
                className={cn("shrink-0", TOUCH, props.large && "size-12")}
                aria-label={t("search.scan")}
                title={t("search.scan")}
                onClick={() => setOpen(true)}
            >
                <ScanBarcode aria-hidden />
            </Button>
            {open ? (
                <CameraScanDialog
                    detector={detector}
                    onClose={() => setOpen(false)}
                    onCode={(code) => {
                        setOpen(false);
                        props.onCode(code);
                    }}
                />
            ) : null}
        </>
    );
}

function CameraScanDialog(props: { detector: Detector; onClose: () => void; onCode: (code: string) => void }) {
    const t = useHospitalityT();
    const video = useRef<HTMLVideoElement>(null);
    const [failed, setFailed] = useState(false);
    const found = useRef(props.onCode);
    found.current = props.onCode;
    // The camera runs only while the dialog is open, and its track is stopped on the way out.
    useEffect(() => {
        const element = video.current;
        if (!element) return;
        let stream: MediaStream | null = null;
        let timer = 0;
        let live = true;
        void (async () => {
            try {
                stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
                if (!live) return;
                element.srcObject = stream;
                await element.play();
            } catch {
                if (live) setFailed(true);
                return;
            }
            let reading = false;
            timer = window.setInterval(() => {
                if (reading || !element.videoWidth) return;
                reading = true;
                props.detector
                    .detect(element)
                    .then((codes) => {
                        const code = codes.find((c) => c.rawValue.trim())?.rawValue.trim();
                        if (!live || !code) return;
                        window.clearInterval(timer);
                        found.current(code);
                    })
                    .catch(() => undefined)
                    .finally(() => {
                        reading = false;
                    });
            }, SCAN_INTERVAL_MS);
        })();
        return () => {
            live = false;
            window.clearInterval(timer);
            for (const track of stream?.getTracks() ?? []) track.stop();
        };
    }, [props.detector]);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("search.scanTitle")}</DialogTitle>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">{t("search.scanHint")}</p>
                {failed ? <p role="alert" className="text-sm text-danger">{t("search.noCamera")}</p> : null}
                <video ref={video} playsInline muted className="aspect-video w-full rounded-md border bg-black object-cover" />
            </DialogContent>
        </Dialog>
    );
}

/** `text` with the parts that match `query` marked. */
export function Highlight({ text, query }: { text: string; query: string }) {
    return (
        <>
            {matchParts(text, query).map((part, i) =>
                part.match ? (
                    <mark key={i} className="rounded-sm bg-amber-200 text-foreground dark:bg-amber-500/40">
                        {part.text}
                    </mark>
                ) : (
                    <span key={i}>{part.text}</span>
                )
            )}
        </>
    );
}

/** Nothing on the menu matches: says what was searched and offers to start over. */
export function NoMatch({ query, text, onClear }: { query: string; text?: string; onClear: () => void }) {
    const t = useHospitalityT();
    return (
        <div className="flex min-w-0 flex-col items-center gap-3 px-4 py-10 text-center" role="status">
            <p className="max-w-full break-words text-sm text-muted-foreground">{text ?? t("search.none", { query: query.trim() })}</p>
            <Button className={TOUCH} variant="outline" onClick={onClear}>
                <X aria-hidden /> {t("search.clear")}
            </Button>
        </div>
    );
}
