"use client";

/**
 * The venue's booking page, in its settings: on or off, the largest party
 * guests may book themselves, its link and QR for the website, a social
 * profile or the door, and a new link when the old one must stop working
 * (asked once more first). Off until a manager turns it on.
 */

import { CopyValue } from "./copy-value";
import { printQr } from "./menu-link-panel";
import { unwrap, useHospitalityT } from "./i18n";
import { hostUi } from "@polaris/app-host/client";
import { HINT, TOUCH, TOUCH_TALL } from "./touch";
import { BOOKING_PARTY_CAP } from "../model/public-booking";
import type { BookingLinkView } from "../lib/public-booking";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Skeleton, Switch, useToast } from "@polaris/ui";
import { ExternalLink, Minus, Plus, Printer, RefreshCw } from "lucide-react";
import { changeBookingLinkAction, readBookingLinkAction, setBookingAction } from "../actions/public-booking";

export function BookingLinkPanel(props: { venueId: string; venueName: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    const qr = useRef<HTMLDivElement>(null);
    const [booking, setBooking] = useState<BookingLinkView | null>(null);
    const [failed, setFailed] = useState(false);
    const [pending, setPending] = useState(false);
    const [confirming, setConfirming] = useState(false);

    const load = useCallback(() => {
        unwrap(() => readBookingLinkAction({ venueId: props.venueId }), t("bookingLink.loadFailed"))
            .then((answer) => setBooking(answer.booking))
            .catch(() => setFailed(true));
    }, [props.venueId, t]);
    useEffect(load, [load]);

    /** Optimistic: the switch and the party move at once, and go back if the save fails. */
    const save = (next: { enabled: boolean; maxParty: number }) => {
        if (!booking || (next.enabled === booking.enabled && next.maxParty === booking.maxParty)) return;
        const before = booking;
        setBooking({ ...booking, ...next });
        setPending(true);
        unwrap(() => setBookingAction({ venueId: props.venueId, ...next }), t("errors.saveFailed"))
            .then((answer) => setBooking(answer.booking))
            .catch((caught: Error) => {
                setBooking(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            })
            .finally(() => setPending(false));
    };

    const change = () => {
        setPending(true);
        unwrap(() => changeBookingLinkAction({ venueId: props.venueId }), t("errors.saveFailed"))
            .then((answer) => {
                setBooking(answer.booking);
                setConfirming(false);
                toast.show({ title: t("bookingLink.changed") });
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };

    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4" data-booking-link>
            <legend className="mb-1 text-sm font-semibold">{t("bookingLink.title")}</legend>
            <p className={HINT}>{t("bookingLink.hint")}</p>
            {failed ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <p role="alert" className="min-w-0 flex-[1_1_16rem] text-sm text-danger">{t("bookingLink.loadFailed")}</p>
                    <Button type="button" variant="outline" className={TOUCH} onClick={() => { setFailed(false); load(); }}>{t("actions.retry")}</Button>
                </div>
            ) : booking === null ? (
                <Skeleton className={`h-8 ${TOUCH_TALL}`} />
            ) : (
                <>
                    <label className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
                        <span className="min-w-0">
                            <span className="block font-medium">{t("bookingLink.enable")}</span>
                            <span className="block text-muted-foreground">{booking.enabled ? t("bookingLink.on") : t("bookingLink.off")}</span>
                        </span>
                        <Switch checked={booking.enabled} disabled={pending} onChange={(enabled: boolean) => save({ enabled, maxParty: booking.maxParty })} aria-label={t("bookingLink.enable")} />
                    </label>
                    {booking.enabled ? (
                        <>
                            <div className={`flex min-w-0 flex-wrap items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
                                <span className="min-w-0">
                                    <span className="block font-medium" id="booking-max-party">{t("bookingLink.maxParty")}</span>
                                    <span className="block text-muted-foreground">{t("bookingLink.maxPartyHint")}</span>
                                </span>
                                <span className="flex shrink-0 items-center gap-2" role="group" aria-labelledby="booking-max-party">
                                    <Button type="button" variant="outline" size="icon" aria-label={t("bookingLink.fewer")} disabled={pending || booking.maxParty <= 1} onClick={() => save({ enabled: true, maxParty: booking.maxParty - 1 })}>
                                        <Minus aria-hidden />
                                    </Button>
                                    <output className="min-w-8 text-center font-semibold tabular-nums">{booking.maxParty}</output>
                                    <Button type="button" variant="outline" size="icon" aria-label={t("bookingLink.more")} disabled={pending || booking.maxParty >= BOOKING_PARTY_CAP} onClick={() => save({ enabled: true, maxParty: booking.maxParty + 1 })}>
                                        <Plus aria-hidden />
                                    </Button>
                                </span>
                            </div>
                            <div className="flex min-w-0 flex-col items-center gap-3 sm:flex-row sm:items-start">
                                <div ref={qr} className="shrink-0 rounded-lg bg-white p-2">
                                    {QRCodeSVG ? <QRCodeSVG value={booking.link} size={144} /> : <Skeleton className="size-36" />}
                                </div>
                                <div className="flex min-w-0 flex-1 flex-col gap-2 self-stretch">
                                    <div className="flex min-w-0 items-center gap-1">
                                        <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={booking.link}>{booking.link}</p>
                                        <CopyValue value={booking.link} label={booking.link} />
                                    </div>
                                    <div className="flex min-w-0 flex-wrap gap-2">
                                        <Button type="button" variant="outline" className={TOUCH} asChild>
                                            <a href={booking.link} target="_blank" rel="noopener noreferrer">
                                                <ExternalLink aria-hidden /> {t("bookingLink.open")}
                                            </a>
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            className={TOUCH}
                                            disabled={!QRCodeSVG}
                                            onClick={() => {
                                                const svg = qr.current?.querySelector("svg")?.outerHTML;
                                                if (svg) printQr(svg, props.venueName, t("bookingLink.scan"));
                                            }}
                                        >
                                            <Printer aria-hidden /> {t("bookingLink.print")}
                                        </Button>
                                    </div>
                                    {confirming ? (
                                        <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3" role="alert">
                                            <p className="text-sm">{t("bookingLink.changeConfirm")}</p>
                                            <div className="flex min-w-0 flex-wrap gap-2">
                                                <Button type="button" variant="danger" className={TOUCH} disabled={pending} onClick={change}>
                                                    <RefreshCw aria-hidden /> {t("bookingLink.change")}
                                                </Button>
                                                <Button type="button" variant="ghost" className={TOUCH} onClick={() => setConfirming(false)}>
                                                    {t("actions.cancel")}
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <Button type="button" variant="ghost" className={`self-start ${TOUCH}`} onClick={() => setConfirming(true)}>
                                            <RefreshCw aria-hidden /> {t("bookingLink.change")}
                                        </Button>
                                    )}
                                </div>
                            </div>
                        </>
                    ) : null}
                </>
            )}
        </fieldset>
    );
}
