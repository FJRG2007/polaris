"use client";

/**
 * Pins a kitchen screen to one station: the device then shows only that
 * station and no station picker (a bar's screen stays the bar's). "Every
 * station" frees it. The server holds it (`lib/devices`); this dialog edits it.
 */

import { TOUCH } from "./touch";
import { useEffect, useState } from "react";
import { unwrap, useHospitalityT } from "./i18n";
import type { DeviceView } from "../lib/devices";
import type { Station } from "../model/stations";
import { readStationsAction } from "../actions/stations";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Select,
    Skeleton,
    settingType,
    useToast
} from "@polaris/ui";

const EVERY = "all";

/** A station's name as screens show it: its own, else its kind's. */
export function stationName(s: Station, t: ReturnType<typeof useHospitalityT>): string {
    return s.name || (s.kind === "other" ? s.key : t(`stations.${s.kind}`));
}

export function DeviceStationDialog(props: {
    device: DeviceView;
    venueId: string;
    onClose: () => void;
    onSave: (stationId: string | null) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [stations, setStations] = useState<Station[] | null>(null);
    const [chosen, setChosen] = useState(props.device.stationId ?? EVERY);
    useEffect(() => {
        unwrap(() => readStationsAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => setStations(answer.stations))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [props.venueId, t, toast]);
    const changed = chosen !== (props.device.stationId ?? EVERY);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="truncate" title={props.device.name}>
                        {t("devices.pin.title", { name: props.device.name })}
                    </DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    {stations === null ? (
                        <Skeleton className="h-10 w-full" />
                    ) : (
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <span className={settingType.title}>{t("devices.pin.station")}</span>
                            <Select
                                value={chosen}
                                aria-label={t("devices.pin.station")}
                                onValueChange={setChosen}
                                options={[
                                    { value: EVERY, label: t("devices.pin.every") },
                                    ...stations.map((s) => ({
                                        value: s.id,
                                        label: stationName(s, t)
                                    }))
                                ]}
                            />
                            <span className={settingType.hint}>{t("devices.pin.hint")}</span>
                        </div>
                    )}
                    <Button
                        className={TOUCH}
                        disabled={!changed || stations === null}
                        onClick={() => props.onSave(chosen === EVERY ? null : chosen)}
                    >
                        {t("devices.save")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
