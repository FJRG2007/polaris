"use client";

/**
 * Where one camera turns as its privacy goes on and off, picked from the
 * positions saved on the camera itself.
 */

import { useState } from "react";
import * as actions from "../actions";
import { usePlacesT } from "../use-places-t";
import type { CameraView } from "../../lib/cameras";
import { useCameraPositions } from "../use-camera-positions";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Select
} from "@polaris/ui";

/** What a picker holds for "leave the camera where it is". */
const STAY = "stay";

export function PositionsDialog({
    camera,
    onClose,
    onSaved
}: {
    camera: CameraView;
    onClose: () => void;
    onSaved: (on: string, off: string) => void;
}) {
    const t = usePlacesT();
    const positions = useCameraPositions(camera.id);
    const [on, setOn] = useState(camera.privacyPreset || STAY);
    const [off, setOff] = useState(camera.publicPreset || STAY);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const dirty = on !== (camera.privacyPreset || STAY) || off !== (camera.publicPreset || STAY);

    const options = (chosen: string) => [
        { value: STAY, label: t("positions.stay") },
        ...(positions ?? []).map((row) => ({ value: row.token, label: row.name })),
        ...(chosen !== STAY && !positions?.some((row) => row.token === chosen)
            ? [{ value: chosen, label: t("positions.saved") }]
            : [])
    ];

    async function save() {
        setBusy(true);
        setError(null);
        const next = { on: on === STAY ? null : on, off: off === STAY ? null : off };
        const result = await actions
            .setPrivacyPositionsAction({ cameraId: camera.id, ...next })
            .catch(() => null);
        setBusy(false);
        if (!result || result.error) {
            setError(result?.error ?? t("positions.failed"));
            return;
        }
        onSaved(next.on ?? "", next.off ?? "");
        onClose();
    }

    const fields = [
        { id: "positions-on", label: t("positions.on"), value: on, change: setOn },
        { id: "positions-off", label: t("positions.off"), value: off, change: setOff }
    ];

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("positions.title", { name: camera.name })}</DialogTitle>
                    <DialogDescription>
                        {positions?.length === 0 ? t("positions.none") : t("positions.about")}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    {fields.map((field) => (
                        <div key={field.id} className="flex min-w-0 flex-col gap-1.5">
                            <label htmlFor={field.id} className="text-xs text-muted-foreground">
                                {field.label}
                            </label>
                            <Select
                                id={field.id}
                                value={field.value}
                                disabled={positions === null || busy}
                                options={options(field.value)}
                                onValueChange={field.change}
                            />
                        </div>
                    ))}
                    {error ? (
                        <p role="alert" className="text-xs text-danger">
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {t("positions.cancel")}
                    </Button>
                    <Button disabled={!dirty || busy} onClick={() => void save()}>
                        {t("positions.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
