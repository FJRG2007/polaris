"use client";

/** The positions saved on a camera, asked of it when one is named. */

import * as actions from "./actions";
import { useEffect, useState } from "react";

export type CameraPositions = readonly { token: string; name: string }[];

/** Null while the camera is being asked. A camera that cannot be asked answers
 *  an empty list, which the screen says. */
export function useCameraPositions(cameraId: string): CameraPositions | null {
    const [found, setFound] = useState<{ cameraId: string; list: CameraPositions } | null>(null);
    useEffect(() => {
        if (!cameraId) return;
        let gone = false;
        void actions
            .ptzPresetsAction(cameraId)
            .catch(() => null)
            .then((result) => {
                if (!gone) setFound({ cameraId, list: result?.presets ?? [] });
            });
        return () => {
            gone = true;
        };
    }, [cameraId]);
    return found && found.cameraId === cameraId ? found.list : null;
}
