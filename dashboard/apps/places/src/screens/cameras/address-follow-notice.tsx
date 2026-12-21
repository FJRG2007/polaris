"use client";

/**
 * What the Address field of a saved camera says about where the camera is.
 *
 * - A camera Polaris found again at a new address (by its MAC) says so.
 * - One whose stored address is silent while its MAC answers elsewhere offers
 *   that address in one click.
 * - One with nothing to go by can be looked for: devices on the reached networks
 *   with its port open, each with address, MAC and maker.
 *
 * Nothing changes until the reader picks an address and saves the form.
 */

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import * as actions from "../actions";
import { usePlacesT } from "../use-places-t";
import type { CameraView } from "../../lib/cameras";
import type { AddressHint, FoundDevice } from "../../lib/camera-find";
import { movedNoticeFresh } from "../../lib/address-follow";

const { runAction } = hostUi.runAction;

const NOTE = "text-[0.75rem] leading-relaxed text-muted-foreground";

export function AddressFollowNotice({
    camera,
    typed,
    onUse
}: {
    camera: Pick<CameraView, "id" | "address" | "addressMovedFrom" | "addressMovedAt">;
    /** What the Address field holds right now. */
    typed: string;
    onUse: (address: string) => void;
}) {
    const t = usePlacesT();
    const [hint, setHint] = useState<AddressHint | null>(null);
    const [found, setFound] = useState<FoundDevice[] | null>(null);
    const [finding, setFinding] = useState(false);

    // Asked once when the dialog opens: it dials the camera.
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const answer = await actions.cameraAddressHintAction(camera.id);
            if (!cancelled && answer.hint) setHint(answer.hint);
        })();
        return () => {
            cancelled = true;
        };
    }, [camera.id]);

    const find = async () => {
        setFinding(true);
        const result = await runAction(
            () => actions.findCameraAction(camera.id),
            () => undefined
        );
        setFinding(false);
        setFound(result?.found ?? []);
    };

    // A suggestion is about the address that was saved; once it is edited the
    // reader is already doing something else.
    const unchanged = typed.trim() === camera.address.trim();
    const moved =
        movedNoticeFresh(camera.addressMovedAt, Date.now()) && camera.addressMovedFrom
            ? t("network.addressMovedFrom", {
                  address: camera.address,
                  from: camera.addressMovedFrom
              })
            : null;

    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            {moved ? <p className={NOTE}>{moved}</p> : null}
            {hint?.state === "moved" && unchanged ? (
                <div className="flex flex-wrap items-center gap-2">
                    <p className={`${NOTE} min-w-0 flex-[1_1_16rem]`}>
                        {t("network.addressFoundAt", { address: hint.address })}
                    </p>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onUse(hint.address)}
                    >
                        {t("network.addressUse")}
                    </Button>
                </div>
            ) : null}
            {hint?.state === "missing" && unchanged ? (
                <div className="flex flex-wrap items-center gap-2">
                    <p className={`${NOTE} min-w-0 flex-[1_1_16rem]`}>
                        {t("network.addressMissing")}
                    </p>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={find}
                        disabled={finding}
                    >
                        {finding ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                        {finding ? t("network.addressFinding") : t("network.addressFind")}
                    </Button>
                </div>
            ) : null}
            {found && found.length === 0 ? (
                <p className={NOTE}>{t("network.addressFindNone")}</p>
            ) : null}
            {found && found.length > 0 ? (
                <ul className="flex flex-col gap-1">
                    {found.map((device) => (
                        <li
                            key={device.address}
                            className="flex flex-wrap items-center gap-2 text-[0.8125rem]"
                        >
                            <span
                                className="min-w-0 flex-[1_1_16rem] truncate"
                                title={device.address}
                            >
                                <span className="font-medium">{device.address}</span>
                                <span className="text-muted-foreground">
                                    {" - "}
                                    {device.mac ?? t("network.addressFindNoMac")}
                                    {" - "}
                                    {device.vendor ?? t("network.addressFindVendor")}
                                    {device.network ? ` - ${device.network}` : ""}
                                </span>
                            </span>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => onUse(device.address)}
                            >
                                {t("network.addressFindUse")}
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
