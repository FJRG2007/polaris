"use client";

/**
 * "Scan QR code" beside a Matter pairing-code box: the camera (or a photo of
 * the code) in place, inside the dialog that is already open, so no second
 * modal appears. What it reads goes into the box the person would have typed
 * in, and a square that is not a Matter code says so and keeps looking. The
 * typed code stays: closing the scanner returns to the box.
 */

import { useState } from "react";
import { ScanLine } from "lucide-react";
import { Button } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { usePlacesT } from "./use-places-t";
import { matterCodeFromScan } from "../lib/matter-code";

export function MatterScan({ onCode }: { onCode: (code: string) => void }) {
    const t = usePlacesT();
    const [open, setOpen] = useState(false);
    const { QrScanPanel } = hostUi.qrScan;
    return (
        <div className="flex flex-col gap-2">
            <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={() => setOpen((was) => !was)}
            >
                <ScanLine className="size-4 shrink-0" />
                {open ? t("matterScan.typeInstead") : t("matterScan.scan")}
            </Button>
            {open ? (
                <QrScanPanel
                    open
                    copy={{
                        title: t("matterScan.title"),
                        intro: t("matterScan.intro"),
                        start: t("matterScan.start"),
                        stop: t("matterScan.stop"),
                        upload: t("matterScan.upload"),
                        noCamera: t("matterScan.noCamera"),
                        denied: t("matterScan.denied"),
                        notFound: t("matterScan.notFound"),
                        notPicture: t("matterScan.notPicture")
                    }}
                    acceptsText={(text: string) => matterCodeFromScan(text) !== null}
                    reject={(value: string) =>
                        matterCodeFromScan(value) === null ? t("matterScan.notMatter") : null
                    }
                    onFound={(value: string) => {
                        const code = matterCodeFromScan(value);
                        if (code) onCode(code);
                    }}
                    onDone={() => setOpen(false)}
                />
            ) : null}
        </div>
    );
}
