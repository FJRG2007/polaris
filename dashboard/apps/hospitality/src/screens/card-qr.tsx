"use client";

/** A customer card's code as a QR, what the till's scanner reads. */

import { hostUi } from "@polaris/app-host/client";

export function CardQr({ value }: { value: string }) {
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    if (!QRCodeSVG) return null;
    return (
        <div className="rounded-lg bg-white p-3">
            <QRCodeSVG value={value} size={192} />
        </div>
    );
}
