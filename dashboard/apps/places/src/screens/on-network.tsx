"use client";

/**
 * "On the network as ..." under a camera or a device: the router's own entry for
 * the same machine, with a link to it. The route answers only an account that can
 * open the Router, and nothing at all is drawn for anybody else or with no router.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePlacesT } from "./use-places-t";

interface Seen {
    readonly name: string;
    readonly port: string | null;
    readonly vlan: number | null;
    readonly href: string;
}

export function OnNetwork({ mac, address }: { mac: string | null; address: string | null }) {
    const t = usePlacesT();
    const [seen, setSeen] = useState<Seen | null>(null);
    useEffect(() => {
        setSeen(null);
        const query = new URLSearchParams();
        if (mac) query.set("mac", mac);
        if (address) query.set("ip", address);
        if (query.size === 0) return;
        const controller = new AbortController();
        void fetch(`/api/router/on-network?${query}`, {
            signal: controller.signal,
            cache: "no-store"
        })
            .then((response): Promise<{ client?: Seen | null }> =>
                response.ok ? response.json() : Promise.resolve({})
            )
            .then((answer) => setSeen(answer.client ?? null))
            .catch(() => undefined);
        return () => controller.abort();
    }, [mac, address]);
    if (!seen) return null;
    const where = [seen.port, seen.vlan === null ? null : `VLAN ${seen.vlan}`] // i18n-ignore
        .filter(Boolean)
        .join(", ");
    return (
        <p className="min-w-0 break-words text-xs text-foreground-subtle">
            <Link href={seen.href} className="underline underline-offset-2 hover:text-foreground">
                {t("network.onNetwork", { name: seen.name })}
            </Link>
            {where ? ` (${where})` : ""}
        </p>
    );
}
