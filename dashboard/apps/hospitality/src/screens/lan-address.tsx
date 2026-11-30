"use client";
/**
 * Where devices are linked, and how they reach the server without internet.
 *
 * The internet address (the Polaris domain) always works and is the one shown
 * first. The LAN addresses come from `/api/instance` and each is proven to be
 * this same Polaris with the instance's signed challenge
 * (`@polaris/core/instance-fallback`, the check every Polaris client uses) -
 * never trusted on its name. A device on the internet address that proves one
 * moves there on its own (`useMoveToLan`): before it is linked by a plain
 * redirect, once linked with a one-use carry, so it never has to be linked twice.
 */
import { TOUCH } from "./touch";
import { queuedCount } from "./offline";
import { useHospitalityT } from "./i18n";
import { useEffect, useState } from "react";
import { carryHref } from "../model/device-carry";
import { Button, cn, settingType, useToast } from "@polaris/ui";
import { readInstance, verifyAlternate } from "@polaris/core/instance-fallback";
import { Check, Copy, Download, Globe, TriangleAlert, Wifi } from "lucide-react";
import { internetOrigin, isLanOrigin, lanOrigins, linkAddress } from "../model/lan-address";
import { copyTextOrThrow } from "@polaris/ui/clipboard";

type Reach = "checking" | "ok" | "failed";

const PROOF_TIMEOUT_MS = 4000;

export interface Addresses {
    /** The Polaris domain, or this page's origin when the instance names none. */
    readonly internet: string | null;
    readonly lan: readonly string[];
    readonly reach: Readonly<Record<string, Reach>>;
    readonly loaded: boolean;
}

/** The internet address and the LAN ones, each LAN one proven (or not) to be this Polaris. */
export function useAddresses(): Addresses {
    const [state, setState] = useState<Addresses>({ internet: null, lan: [], reach: {}, loaded: false });
    useEffect(() => {
        const stop = new AbortController();
        const here = window.location.origin;
        fetch("/api/instance", { cache: "no-store", signal: stop.signal })
            .then((r) => (r.ok ? r.json() : {}))
            .catch(() => ({}))
            .then((body: { addresses?: unknown }) => {
                if (stop.signal.aborted) return;
                const addresses = Array.isArray(body.addresses) ? body.addresses : [];
                const record = readInstance(body);
                const lan = lanOrigins(addresses);
                setState({ internet: internetOrigin(addresses, here), lan, reach: Object.fromEntries(lan.map((o) => [o, "checking" as Reach])), loaded: true });
                for (const origin of lan) {
                    // An older Polaris that cannot sign is never treated as proven.
                    const proof = record ? verifyAlternate(origin, record, fetch.bind(globalThis), PROOF_TIMEOUT_MS) : Promise.resolve({ kind: "different" as const });
                    void proof.then((verdict) => {
                        if (!stop.signal.aborted) setState((s) => ({ ...s, reach: { ...s.reach, [origin]: verdict.kind === "same" ? "ok" : "failed" } }));
                    });
                }
            });
        return () => stop.abort();
    }, []);
    return state;
}

/**
 * Moves a device opened on the internet address to a proven LAN address, on
 * its own. Only right after the page opens, before anybody touched it, and
 * with nothing waiting in its offline queue - the queue and any half-typed
 * order belong to this address, and are never left behind.
 */
export function useMoveToLan(addresses: Addresses, linked: boolean): void {
    const [touched, setTouched] = useState(false);
    useEffect(() => {
        const mark = () => setTouched(true);
        window.addEventListener("pointerdown", mark, { once: true });
        window.addEventListener("keydown", mark, { once: true });
        return () => {
            window.removeEventListener("pointerdown", mark);
            window.removeEventListener("keydown", mark);
        };
    }, []);
    const target = addresses.lan.find((o) => addresses.reach[o] === "ok");
    useEffect(() => {
        if (touched || !target || isLanOrigin(window.location.origin)) return;
        let stopped = false;
        void (async () => {
            if ((await queuedCount().catch(() => 1)) > 0 || stopped) return;
            if (!linked) return window.location.replace(linkAddress(target));
            const answer = (await fetch("/api/hospitality/devices", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ step: "carry" })
            })
                .then((r) => r.json())
                .catch(() => ({}))) as { carry?: unknown };
            if (!stopped && typeof answer.carry === "string") window.location.replace(carryHref(target, answer.carry));
        })();
        return () => {
            stopped = true;
        };
    }, [target, touched, linked]);
}

function AddressRow(props: { icon: "internet" | "lan"; label: string; address: string; reach?: Reach }) {
    const t = useHospitalityT();
    const toast = useToast();
    const copy = () =>
        copyTextOrThrow(props.address).then(
            () => toast.show({ title: t("lan.copied") }),
            () => toast.show({ title: t("errors.saveFailed") })
        );
    const Icon = props.icon === "internet" ? Globe : Wifi;
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-1 flex-col">
                <span className={cn(settingType.hint)}>{props.label}</span>
                <code className="truncate text-sm" title={props.address}>{props.address}</code>
            </div>
            {props.reach ? (
                <span className={cn("flex shrink-0 items-center gap-1 text-xs", props.reach === "ok" ? "text-emerald-700 dark:text-emerald-400" : props.reach === "failed" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
                    {props.reach === "ok" ? <Check aria-hidden className="size-4 shrink-0" /> : props.reach === "failed" ? <TriangleAlert aria-hidden className="size-4 shrink-0" /> : null}
                    {t(`lan.reach.${props.reach}`)}
                </span>
            ) : null}
            <Button className={TOUCH} size="sm" variant="outline" onClick={copy}>
                <Copy aria-hidden /> {t("lan.copy")}
            </Button>
        </li>
    );
}

/** On the Devices tab: the address to open on a device, the LAN ones and their check, and the certificate. */
export function LanAddressPanel() {
    const t = useHospitalityT();
    const addresses = useAddresses();
    return (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby="hospitality-addresses">
            <div className="flex min-w-0 flex-col gap-1">
                <h2 id="hospitality-addresses" className="text-base font-semibold">{t("lan.title")}</h2>
                <p className={cn(settingType.hint)}>{t("lan.hint")}</p>
            </div>
            <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                {addresses.internet ? (
                    <AddressRow icon="internet" label={t("lan.internet")} address={linkAddress(addresses.internet)} />
                ) : addresses.loaded ? null : (
                    <li className="px-3 py-2.5">
                        <span className="block h-9 animate-pulse rounded bg-muted" aria-hidden />
                    </li>
                )}
                {addresses.lan.map((origin) => (
                    <AddressRow key={origin} icon="lan" label={t("lan.local")} address={linkAddress(origin)} reach={addresses.reach[origin]} />
                ))}
            </ul>
            {addresses.lan.length > 0 ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <p className={cn(settingType.hint, "min-w-0 flex-1")}>{t("lan.certHint")}</p>
                    <Button className={TOUCH} size="sm" variant="outline" asChild>
                        <a href="/api/system/local-ca" download>
                            <Download aria-hidden /> {t("lan.cert")}
                        </a>
                    </Button>
                </div>
            ) : null}
        </section>
    );
}
