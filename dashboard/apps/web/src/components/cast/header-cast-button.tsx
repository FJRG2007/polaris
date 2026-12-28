"use client";

/**
 * "Share to a TV" in the top bar, the way a browser offers Cast from its menu:
 * this screen, or a file, on any of the account's Polaris TVs, from anywhere in
 * Polaris. Drawn only for somebody who has one; the list is the last one known,
 * checked again in the background.
 */

import { useEffect, useState } from "react";
import { TV_PREFIX } from "@/lib/tv/show/media";
import { readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { HeaderCast, type OwnTv } from "./header-cast-panel";

const KEY = "header-cast:tvs";
const KEPT_MS = 5 * 60_000;

async function ownTvs(): Promise<OwnTv[] | null> {
    const response = await fetch("/api/cast/devices?only=polaris");
    if (!response.ok) return null;
    const { devices } = (await response.json()) as {
        devices: { id: string; name: string; transport: string | null }[];
    };
    return devices
        .filter((one) => one.transport === "polaris" && one.id.startsWith(TV_PREFIX))
        .map((one) => ({ keyId: one.id.slice(TV_PREFIX.length), name: one.name }));
}

export function HeaderCastButton() {
    const [tvs, setTvs] = useState<readonly OwnTv[]>([]);
    useEffect(() => {
        let live = true;
        const kept = readSnapshot<OwnTv[]>(KEY, KEPT_MS);
        if (kept) setTvs(kept.value);
        ownTvs()
            .then((found) => {
                if (!live || !found) return;
                writeSnapshot(KEY, found);
                setTvs(found);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, []);
    if (tvs.length === 0) return null;
    return (
        <ClientMessages namespaces={["cast"]} fallback={null}>
            <HeaderCast tvs={tvs} />
        </ClientMessages>
    );
}
