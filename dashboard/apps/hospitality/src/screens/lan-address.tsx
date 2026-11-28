"use client";
/**
 * Where tills and tablets should be linked so service goes on without
 * internet: the server's LAN address, checked live from this browser. A
 * failed check is another network or a certificate this device does not
 * trust yet, and the certificate is one tap away.
 */
import { TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { useEffect, useState } from "react";
import { Button, cn, useToast } from "@polaris/ui";
import { Check, Copy, Download, TriangleAlert } from "lucide-react";
import { isLanOrigin, lanOrigins, linkAddress } from "../model/lan-address";

type Reach = "checking" | "ok" | "failed";

/** The server's LAN origins and whether this browser reaches each one over trusted HTTPS. */
export function useLanAddresses(): { origins: string[]; reach: Record<string, Reach>; loaded: boolean } {
    const [origins, setOrigins] = useState<string[]>([]);
    const [reach, setReach] = useState<Record<string, Reach>>({});
    const [loaded, setLoaded] = useState(false);
    useEffect(() => {
        const stop = new AbortController();
        fetch("/api/instance", { cache: "no-store", signal: stop.signal })
            .then((r) => (r.ok ? r.json() : { addresses: [] }))
            .then((body: { addresses?: unknown }) => {
                const found = lanOrigins(Array.isArray(body.addresses) ? body.addresses : []);
                setOrigins(found);
                setReach(Object.fromEntries(found.map((o) => [o, "checking" as Reach])));
                for (const origin of found) {
                    // An untrusted certificate fails the request the same way a wrong network does.
                    fetch(`${origin}/api/instance`, { cache: "no-store", signal: AbortSignal.any([stop.signal, AbortSignal.timeout(4000)]) })
                        .then((r) => setReach((all) => ({ ...all, [origin]: r.ok ? "ok" : "failed" })))
                        .catch(() => setReach((all) => ({ ...all, [origin]: "failed" })));
                }
            })
            .catch(() => undefined)
            .finally(() => setLoaded(true));
        return () => stop.abort();
    }, []);
    return { origins, reach, loaded };
}

/** On the Devices tab: the address to link devices on, its live check, and the certificate. */
export function LanAddressPanel() {
    const t = useHospitalityT();
    const toast = useToast();
    const { origins, reach, loaded } = useLanAddresses();
    if (loaded && origins.length === 0) return null;
    const copy = (text: string) =>
        navigator.clipboard.writeText(text).then(
            () => toast.show({ title: t("lan.copied") }),
            () => toast.show({ title: t("errors.saveFailed") })
        );
    const tone = (r: Reach | undefined) => (r === "ok" ? "text-emerald-700 dark:text-emerald-400" : r === "failed" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground");
    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
            <h2 className="text-base font-semibold">{t("lan.title")}</h2>
            <p className="text-sm text-muted-foreground">{t("lan.hint")}</p>
            <ul className="flex flex-col gap-1.5">
                {origins.map((origin) => (
                    <li key={origin} className="flex min-w-0 flex-wrap items-center gap-2">
                        <code className="min-w-0 flex-1 truncate text-sm" title={linkAddress(origin)}>{linkAddress(origin)}</code>
                        <span className={cn("flex shrink-0 items-center gap-1 text-xs", tone(reach[origin]))}>
                            {reach[origin] === "ok" ? <Check aria-hidden className="size-4 shrink-0" /> : reach[origin] === "failed" ? <TriangleAlert aria-hidden className="size-4 shrink-0" /> : null}
                            {t(`lan.reach.${reach[origin] ?? "checking"}`)}
                        </span>
                        <Button className={TOUCH} size="sm" variant="outline" onClick={() => copy(linkAddress(origin))}>
                            <Copy aria-hidden /> {t("lan.copy")}
                        </Button>
                    </li>
                ))}
            </ul>
            <p className="text-sm text-muted-foreground">{t("lan.certHint")}</p>
            <Button className={cn(TOUCH, "self-start")} size="sm" variant="outline" asChild>
                <a href="/api/system/local-ca" download>
                    <Download aria-hidden /> {t("lan.cert")}
                </a>
            </Button>
        </section>
    );
}

/** On an unlinked device opened on the public domain: move to the LAN address before linking, when this device reaches it. */
export function UseLanAddress() {
    const t = useHospitalityT();
    const { origins, reach } = useLanAddresses();
    const [here, setHere] = useState<string | null>(null);
    useEffect(() => setHere(window.location.origin), []);
    if (!here || isLanOrigin(here)) return null;
    const working = origins.find((o) => reach[o] === "ok");
    if (!working) return null;
    return (
        <div className="flex max-w-sm flex-col items-center gap-2 rounded-lg border p-3 text-sm">
            <p>{t("lan.moveHint")}</p>
            <Button className={TOUCH} onClick={() => window.location.assign(linkAddress(working))}>
                {t("lan.move")}
            </Button>
        </div>
    );
}
