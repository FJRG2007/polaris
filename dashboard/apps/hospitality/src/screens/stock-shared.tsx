"use client";

/**
 * Pieces every stock section uses: quantities written in their unit, a
 * quantity field with its unit, the item picker (searched on the server), a
 * file download, and the camera barcode reader where the browser has one.
 */

import { Camera, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Input, Select } from "@polaris/ui";
import { TOUCH } from "./touch";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { searchStockItemsAction } from "../actions/stock";
import { compatibleUnits, fromBase, parseQuantity, toBase, type StockUnit } from "../model/stock-units";

export interface PickedItem {
    readonly id: string;
    readonly name: string;
    readonly unit: StockUnit;
    readonly cost: number;
    readonly category: string;
}

/** Base units written in a unit, in the reader's numbers: "1,5 kg". */
export function useQuantity() {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    return useCallback(
        (base: number, unit: StockUnit) => t("stock.amount", { value: format.number(fromBase(base, unit), { maximumFractionDigits: 3 }), unit: t(`stock.unitShort.${unit}`) }),
        [format, t]
    );
}

/** A quantity in the reader's numbers, unit chosen among those of the item's kind. */
export function QuantityField(props: {
    value: string;
    onChange: (value: string) => void;
    unit: StockUnit;
    onUnit?: (unit: StockUnit) => void;
    /** The item's own unit: the others offered are of the same kind. */
    itemUnit: StockUnit;
    label: string;
    signed?: boolean;
    autoFocus?: boolean;
}) {
    const t = useHospitalityT();
    const units = compatibleUnits(props.itemUnit);
    const bad = props.value.trim() !== "" && parseQuantity(props.value, props.signed) === null;
    return (
        <div className="flex min-w-0 gap-2">
            <Input
                className="min-w-0 flex-1"
                value={props.value}
                onChange={(e) => props.onChange(e.target.value)}
                inputMode="decimal"
                aria-label={props.label}
                aria-invalid={bad || undefined}
                placeholder="0"
                autoFocus={props.autoFocus}
            />
            {props.onUnit && units.length > 1 ? (
                <Select className="w-24 shrink-0" value={props.unit} onValueChange={(u) => props.onUnit?.(u as StockUnit)} options={units.map((u) => ({ value: u, label: t(`stock.unitShort.${u}`) }))} aria-label={t("stock.item.unit")} />
            ) : (
                <span className="flex w-16 shrink-0 items-center text-sm text-muted-foreground">{t(`stock.unitShort.${props.unit}`)}</span>
            )}
        </div>
    );
}

/** A typed quantity in `unit` as base units, or null. */
export function typedBase(value: string, unit: StockUnit, signed = false): number | null {
    const q = parseQuantity(value, signed);
    return q === null ? null : toBase(q, unit);
}

/**
 * Picks a stock item. The list is searched on the server (at most 200 come
 * back) and drawn by `Select`, which searches what it was sent.
 */
export function ItemPicker(props: { value: string; onPick: (item: PickedItem) => void; exclude?: readonly string[]; label: string }) {
    const t = useHospitalityT();
    const [q, setQ] = useState("");
    const [items, setItems] = useState<PickedItem[]>([]);
    useEffect(() => {
        let live = true;
        const timer = setTimeout(() => {
            unwrap(() => searchStockItemsAction({ q, take: 200 }), t("errors.loadFailed"))
                .then((answer) => live && setItems(answer.items))
                .catch(() => live && setItems([]));
        }, q ? 250 : 0);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [q, t]);
    const options = items.filter((i) => i.id === props.value || !props.exclude?.includes(i.id)).map((i) => ({ value: i.id, label: i.category ? `${i.name} - ${i.category}` : i.name }));
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("stock.searchItems")} aria-label={t("stock.searchItems")} />
            <Select
                value={props.value}
                onValueChange={(id) => {
                    const item = items.find((i) => i.id === id);
                    if (item) props.onPick(item);
                }}
                options={options}
                placeholder={items.length === 0 ? t("stock.noItemsFound") : t("stock.pickItem")}
                aria-label={props.label}
            />
        </div>
    );
}

export function download(name: string, content: string | Uint8Array, type?: string) {
    const kind = type ?? (typeof content === "string" ? "text/csv;charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const url = URL.createObjectURL(new Blob([content as BlobPart], { type: kind }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Detector {
    detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}

/** Whether this browser reads barcodes from the camera (Chrome on Android, Safari 17+...). */
export function canScan(): boolean {
    return typeof window !== "undefined" && "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);
}

/**
 * The camera, reading barcodes until one is found. Offered only where the
 * browser has a barcode reader; everywhere else the code is typed or searched.
 */
export function BarcodeScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
    const t = useHospitalityT();
    const video = useRef<HTMLVideoElement>(null);
    const [failed, setFailed] = useState(false);
    const latest = useRef(onCode);
    latest.current = onCode;
    useEffect(() => {
        let stream: MediaStream | null = null;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const Ctor = (window as unknown as { BarcodeDetector: new (o?: { formats?: string[] }) => Detector }).BarcodeDetector;
        const detector = new Ctor();
        navigator.mediaDevices
            .getUserMedia({ video: { facingMode: "environment" } })
            .then(async (s) => {
                stream = s;
                if (stopped || !video.current) return s.getTracks().forEach((track) => track.stop());
                video.current.srcObject = s;
                await video.current.play();
                const look = async () => {
                    if (stopped || !video.current) return;
                    try {
                        const found = await detector.detect(video.current);
                        const code = found[0]?.rawValue;
                        if (code) return latest.current(code);
                    } catch {
                        // A frame it could not read: the next one may.
                    }
                    timer = setTimeout(() => void look(), 250);
                };
                void look();
            })
            .catch(() => setFailed(true));
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
            stream?.getTracks().forEach((track) => track.stop());
        };
    }, []);
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border p-2">
            {failed ? <p role="alert" className="text-sm text-destructive">{t("stock.count.cameraFailed")}</p> : <video ref={video} className="aspect-video w-full rounded-md bg-black object-cover" muted playsInline />}
            <Button variant="outline" className={TOUCH} onClick={onClose}>
                <X aria-hidden /> {t("stock.count.stopCamera")}
            </Button>
        </div>
    );
}

export function ScanButton({ onClick }: { onClick: () => void }) {
    const t = useHospitalityT();
    return (
        <Button variant="outline" className={TOUCH} onClick={onClick} aria-label={t("stock.count.scan")} title={t("stock.count.scan")}>
            <Camera aria-hidden /> <span className="hidden sm:inline">{t("stock.count.scan")}</span>
        </Button>
    );
}
