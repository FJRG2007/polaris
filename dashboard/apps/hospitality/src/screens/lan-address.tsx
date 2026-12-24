"use client";
/**
 * Where devices are linked, and how they reach the server without internet.
 *
 * The internet address (the Polaris domain) always works and is the one shown
 * first. The LAN addresses come from `/api/instance` and each is proven to be
 * this same Polaris with the instance's signed challenge
 * (`@polaris/core/instance-fallback`, the check every Polaris client uses) -
 * never trusted on its name. A device stays on the address it was opened from;
 * it moves to a proven LAN address (`useMoveToLan`) only when the device chose
 * the local network, or was opened on a bare address with no domain: before it
 * is linked by a plain redirect, once linked with a one-use carry, so it never
 * has to be linked twice.
 */
import { HINT, TOUCH } from "./touch";
import { queuedCount } from "./offline";
import { useHospitalityT } from "./i18n";
import { useEffect, useState } from "react";
import { carryHref } from "../model/device-carry";
import { CopyValue } from "./copy-value";
import { hostUi } from "@polaris/app-host/client";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, cn } from "@polaris/ui";
import { readInstance, verifyAlternate } from "@polaris/core/instance-fallback";
import { Check, Download, Globe, QrCode, ShieldQuestion, TriangleAlert, Wifi } from "lucide-react";
import { useConnectionPref } from "./view-prefs";
import { autoMoveTarget, classifyReach, internetOrigin, lanOrigins, linkAddress, onVenueCertificate, type AddressReach, type ProbeVerdict } from "../model/lan-address";

const PROOF_TIMEOUT_MS = 4000;

export interface Addresses {
    /** The Polaris domain, or this page's origin when the instance names none. */
    readonly internet: string | null;
    readonly lan: readonly string[];
    /** Every address's check, the internet one included (`classifyReach`). */
    readonly reach: Readonly<Record<string, AddressReach>>;
    readonly loaded: boolean;
}

/**
 * The internet address and the LAN ones, each proven (or not) to be this Polaris,
 * and labeled by what this browser can actually tell: an address on the venue
 * certificate that does not answer is "not confirmed", not "not reached" (BUG-0192).
 */
export function useAddresses(): Addresses {
    const [state, setState] = useState<{ internet: string | null; lan: string[]; verdicts: Record<string, ProbeVerdict>; loaded: boolean }>({ internet: null, lan: [], verdicts: {}, loaded: false });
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
                const internet = internetOrigin(addresses, here);
                setState({ internet, lan, verdicts: {}, loaded: true });
                const probed = [...(internet ? [internet] : []), ...lan].filter((origin) => origin !== here);
                for (const origin of probed) {
                    // An older Polaris that cannot sign is never treated as proven.
                    const proof: Promise<ProbeVerdict> = record ? verifyAlternate(origin, record, fetch.bind(globalThis), PROOF_TIMEOUT_MS) : Promise.resolve({ kind: "different" });
                    void proof.then((verdict) => {
                        if (!stop.signal.aborted) setState((s) => ({ ...s, verdicts: { ...s.verdicts, [origin]: verdict } }));
                    });
                }
            });
        return () => stop.abort();
    }, []);
    const all = [...(state.internet ? [state.internet] : []), ...state.lan];
    const reach = typeof window === "undefined" ? {} : classifyReach(all, state.verdicts, window.location.origin);
    return { internet: state.internet, lan: state.lan, reach, loaded: state.loaded };
}

/**
 * Moves a device to a proven LAN address when `autoMoveTarget` says so: it was
 * opened on a bare address, or this device chose the local network. Only right
 * after the page opens, before anybody touched it - or right after somebody
 * chose the local network here - and with nothing waiting in its offline queue:
 * the queue and any half-typed order belong to this address, and are never left
 * behind. A device opened on a domain stays on it (the reported case: a link
 * opened on the Polaris domain landed on `lan-192-168-...`).
 */
export function useMoveToLan(addresses: Addresses, linked: boolean): void {
    const [touched, setTouched] = useState(false);
    const [connection] = useConnectionPref();
    const [openedWith] = useState(connection);
    useEffect(() => {
        const mark = () => setTouched(true);
        window.addEventListener("pointerdown", mark, { once: true });
        window.addEventListener("keydown", mark, { once: true });
        return () => {
            window.removeEventListener("pointerdown", mark);
            window.removeEventListener("keydown", mark);
        };
    }, []);
    const target = typeof window === "undefined" ? null : autoMoveTarget(window.location.origin, addresses.lan, addresses.reach, connection === "lan");
    // Choosing the local network is a touch too, and the one that asks for the move.
    const blocked = touched && !(connection === "lan" && openedWith !== "lan");
    useEffect(() => {
        if (blocked || !target) return;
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
    }, [target, blocked, linked]);
}

const REACH_TONE: Record<AddressReach, string> = {
    checking: "text-muted-foreground",
    ok: "text-emerald-700 dark:text-emerald-400",
    other: "text-amber-700 dark:text-amber-400",
    unreachable: "text-amber-700 dark:text-amber-400",
    certificate: "text-muted-foreground"
};

/**
 * The link page of one address as a QR, so a new device opens it with its
 * camera instead of somebody typing the address into it (BUG-0221). An address
 * only the venue certificate vouches for keeps the certificate beside it: the
 * device has to trust it before that page opens.
 */
function AddressQr(props: { label: string; address: string; venueCertificate: boolean }) {
    const t = useHospitalityT();
    const [open, setOpen] = useState(false);
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    if (!QRCodeSVG) return null;
    const name = `${t("lan.qr")}: ${props.label}`;
    return (
        <>
            <Button className={TOUCH} variant="ghost" size="icon" aria-label={name} title={name} onClick={() => setOpen(true)}>
                <QrCode aria-hidden />
            </Button>
            {open ? (
                <Dialog open onOpenChange={(next) => !next && setOpen(false)}>
                    <DialogContent className="sm:max-w-sm">
                        <DialogHeader>
                            <DialogTitle>{props.label}</DialogTitle>
                        </DialogHeader>
                        <div className="flex min-w-0 flex-col items-center gap-3">
                            <p className="text-center text-sm text-muted-foreground">{t("lan.qrHint")}</p>
                            <div className="rounded-lg bg-white p-3" role="img" aria-label={name}>
                                <QRCodeSVG value={props.address} size={224} />
                            </div>
                            <div className="flex w-full min-w-0 items-center gap-1">
                                <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={props.address}>{props.address}</p>
                                <CopyValue value={props.address} label={props.label} />
                            </div>
                            {props.venueCertificate ? (
                                <div className="flex w-full min-w-0 flex-col gap-2">
                                    <p className={cn(HINT)}>{t("lan.certHint")}</p>
                                    <Button className={TOUCH} size="sm" variant="outline" asChild>
                                        <a href="/api/system/local-ca" download>
                                            <Download aria-hidden /> {t("lan.cert")}
                                        </a>
                                    </Button>
                                </div>
                            ) : null}
                        </div>
                    </DialogContent>
                </Dialog>
            ) : null}
        </>
    );
}

function AddressRow(props: { icon: "internet" | "lan"; label: string; origin: string; reach?: AddressReach }) {
    const t = useHospitalityT();
    const Icon = props.icon === "internet" ? Globe : Wifi;
    const address = linkAddress(props.origin);
    // A LAN address that answers as another server, or not at all, is not one to hand a new device.
    const scannable = props.icon === "internet" || (props.reach !== "other" && props.reach !== "unreachable");
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                <span className={cn(HINT)}>{props.label}</span>
                <code className="truncate text-sm" title={address}>{address}</code>
            </div>
            {props.reach === "certificate" ? (
                // Not answered, and the venue certificate may be why: the label says
                // so and the certificate is right there, rather than "not reached".
                <a className={cn("ms-auto", "flex shrink-0 items-center gap-1 text-xs underline-offset-2 hover:underline", REACH_TONE.certificate)} href="/api/system/local-ca" download title={t("lan.certHint")}>
                    <ShieldQuestion aria-hidden className="size-4 shrink-0" />
                    {t("lan.reach.certificate")}
                </a>
            ) : props.reach ? (
                <span className={cn("flex shrink-0 items-center gap-1 text-xs", REACH_TONE[props.reach])}>
                    {props.reach === "ok" ? <Check aria-hidden className="size-4 shrink-0" /> : props.reach === "unreachable" || props.reach === "other" ? <TriangleAlert aria-hidden className="size-4 shrink-0" /> : null}
                    {t(`lan.reach.${props.reach}`)}
                </span>
            ) : null}
            <div className="flex shrink-0 items-center gap-1">
                {scannable ? <AddressQr label={props.label} address={address} venueCertificate={onVenueCertificate(props.origin)} /> : null}
                <CopyValue value={address} label={props.label} />
            </div>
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
                <p className={cn(HINT)}>{t("lan.hint")}</p>
            </div>
            <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                {addresses.internet ? (
                    <AddressRow icon="internet" label={t("lan.internet")} origin={addresses.internet} reach={addresses.reach[addresses.internet]} />
                ) : addresses.loaded ? null : (
                    <li className="px-3 py-2.5">
                        <span className="block h-9 animate-pulse rounded bg-muted" aria-hidden />
                    </li>
                )}
                {addresses.lan.map((origin) => (
                    <AddressRow key={origin} icon="lan" label={t("lan.local")} origin={origin} reach={addresses.reach[origin]} />
                ))}
            </ul>
            {addresses.lan.length > 0 ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <p className={cn(HINT, "min-w-0 flex-[1_1_16rem]")}>{t("lan.certHint")}</p>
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
