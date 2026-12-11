"use client";

/**
 * A product's or category's image: chosen from the photos the app ships, from
 * the web, or through the shared picker (this computer, the phone's camera or
 * gallery, Drive) - all from one dialog - or dropped on the box or pasted.
 * Whatever is chosen is stored by the app's own image route and the product
 * keeps the address it gives, never a remote one: a bundled photo as it is
 * (already square WebP), anything else through the crop dialog Polaris uses for
 * every picture (square, resized, WebP, no EXIF).
 *
 * A logo (`fit="contain"`) keeps its own shape: it is not cropped to a square
 * but redrawn whole as WebP (transparency kept, no EXIF) and shown uncut.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { ImageLibraryDialog } from "./image-library-dialog";
import { useHospitalityT } from "./i18n";
import { ImageUp, X } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import { MENU_PICTURE_CROP } from "../model/image";
import { Button, cn, useToast } from "@polaris/ui";

const { ImageCropDialog } = hostUi.imageCropper;
const { useChooseFiles } = hostUi.filePicker;
const ACCEPTED = "image/png,image/jpeg,image/webp,image/gif";

/** The widest a logo is stored: the widest paper prints 576 dots, the customer screen a little more. */
const LOGO_MAX_WIDTH = 1024;

/** A picture redrawn whole as WebP no wider than a logo needs: no crop, no EXIF, transparency kept. */
async function wholeWebp(blob: Blob): Promise<Blob> {
    const bitmap = await createImageBitmap(blob);
    try {
        const scale = Math.min(1, LOGO_MAX_WIDTH / bitmap.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("encode"))), "image/webp", 0.92));
    } finally {
        bitmap.close();
    }
}

export function PictureField(props: {
    value: string;
    onChange: (url: string) => void;
    /** What the product is called, to search with. */
    query?: string;
    /** "contain": a logo, kept whole instead of cropped to a square. */
    fit?: "cover" | "contain";
    id?: string;
}) {
    const whole = props.fit === "contain";
    const t = useHospitalityT();
    const toast = useToast();
    const [choose, picker] = useChooseFiles();
    const [file, setFile] = useState<Blob | null>(null);
    const [busy, setBusy] = useState(false);
    const [over, setOver] = useState(false);
    const [browsing, setBrowsing] = useState(false);
    /** The address that failed to load, so the box shows the icon instead of a broken image. */
    const [failed, setFailed] = useState("");

    const take = (blob: Blob | null | undefined) => {
        if (!blob || !blob.type.startsWith("image/")) return;
        setBrowsing(false);
        if (!whole) return setFile(blob);
        setBusy(true);
        wholeWebp(blob)
            .then(upload)
            .catch(() => {
                setBusy(false);
                toast.show({ title: t("errors.saveFailed"), body: t("picture.failed") });
            });
    };

    const upload = (blob: Blob) => {
        setBusy(true);
        fetch("/api/hospitality/images", { method: "POST", body: blob, headers: { "content-type": blob.type || "image/webp" } })
            .then(async (response) => {
                const answer = (await response.json().catch(() => ({}))) as { url?: unknown };
                if (!response.ok || typeof answer.url !== "string") throw new Error(t("picture.failed"));
                props.onChange(answer.url);
                setFile(null);
                setBrowsing(false);
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setBusy(false));
    };

    return (
        <div
            id={props.id}
            className={cn("flex min-w-0 items-center gap-3 rounded-lg border border-dashed p-2", over && "border-primary bg-primary/5")}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files[0]); }}
            onPaste={(e) => take([...e.clipboardData.items].find((i) => i.type.startsWith("image/"))?.getAsFile())}
        >
            <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                {props.value && failed !== props.value ? <img src={props.value} alt="" className={cn("size-full", whole ? "object-contain" : "object-cover")} onError={() => setFailed(props.value)} /> : <ImageUp aria-hidden className="size-6 text-muted-foreground" />}
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" className={TOUCH} disabled={busy} onClick={() => setBrowsing(true)}>
                    <ImageUp aria-hidden /> {t("picture.choose")}
                </Button>
                {props.value ? (
                    <Button type="button" size="sm" variant="ghost" className={TOUCH} onClick={() => props.onChange("")}>
                        <X aria-hidden /> {t("picture.remove")}
                    </Button>
                ) : null}
                <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">{t("picture.hint")}</span>
            </div>
            {picker}
            {browsing && !file ? (
                <ImageLibraryDialog
                    initialQuery={props.query?.trim() ?? ""}
                    busy={busy}
                    onLibrary={upload}
                    onWeb={take}
                    onDevice={() => void choose({ accept: ACCEPTED, title: t("picture.choose") }).then((files) => take(files[0]))}
                    onClose={() => setBrowsing(false)}
                />
            ) : null}
            {file ? <ImageCropDialog file={file} shape={MENU_PICTURE_CROP} busy={busy} onCancel={() => setFile(null)} onCropped={upload} /> : null}
        </div>
    );
}
