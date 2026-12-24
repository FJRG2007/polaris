"use client";

/**
 * The screen the customer faces at the till: what they are being charged while
 * the till's pay dialog is open, then a thank-you with the change and the
 * receipt's QR for a few minutes, then the venue's name. Numbered, so a venue
 * with two tills gives each its own; the number is kept on this device.
 */

import { TOUCH } from "./touch";
import { BillSkeleton } from "./skeleton-shapes";
import { LoadFailed } from "./states";
import { Button, Select } from "@polaris/ui";
import { useHospitalityFormat } from "./format";
import { hostUi } from "@polaris/app-host/client";
import { useHospitalityLive } from "./live-client";
import { readDisplayAction } from "../actions/display";
import { useCallback, useEffect, useRef, useState } from "react";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { DISPLAY_SCREENS, readScreen, type DisplayView } from "../model/display";

const NUMBER_KEY = "hospitality:display-number";
/** Set once the setup note was dismissed on this device. */
const SETUP_KEY = "hospitality:display-setup-seen";
const TOPICS = ["display", "orders", "cash"] as const;

function keptNumber(): number {
    try {
        return readScreen(localStorage.getItem(NUMBER_KEY)) ?? 1;
    } catch {
        return 1;
    }
}

export function CustomerDisplay() {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const [screen, setScreen] = useState(1);
    const [venueId, setVenueId] = useState<string | null>(null);
    const [view, setView] = useState<DisplayView | null>(() => readCache<DisplayView>("display"));
    const [failed, setFailed] = useState<string | null>(null);
    const shown = useRef(view);
    shown.current = view;
    /** Answers arrive out of order when the till moves fast; only the newest is drawn. */
    const asked = useRef(0);

    useEffect(() => setScreen(keptNumber()), []);
    // Read after mount: the server render has no storage, and a note that flashes on every load is worse than none.
    const [setupSeen, setSetupSeen] = useState(true);
    useEffect(() => {
        try {
            setSetupSeen(localStorage.getItem(SETUP_KEY) === "1");
        } catch {
            setSetupSeen(false);
        }
    }, []);
    const dismissSetup = () => {
        setSetupSeen(true);
        try {
            localStorage.setItem(SETUP_KEY, "1");
        } catch {
            // Storage refused: the note leaves for this visit only.
        }
    };

    const load = useCallback(() => {
        const ask = ++asked.current;
        unwrap(() => readDisplayAction({ venueId: chosenVenue(), screen }), t("errors.loadFailed"))
            .then((answer) => {
                if (ask !== asked.current) return;
                setVenueId(answer.venueId);
                setFailed(null);
                setView(answer.view);
                writeCache("display", answer.view);
            })
            // Facing the customer: an error stays off this screen while something is drawn.
            .catch((caught: Error) => shown.current === null && setFailed(caught.message));
    }, [screen, t]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load, TOPICS);
    useEffect(() => {
        const timer = setInterval(load, 30_000);
        return () => clearInterval(timer);
    }, [load]);
    // The thank-you leaves on its own when its time is up.
    const until = view?.state === "paid" ? view.until : null;
    useEffect(() => {
        if (!until) return;
        const timer = setTimeout(load, Math.max(1_000, new Date(until).getTime() - Date.now() + 500));
        return () => clearTimeout(timer);
    }, [until, load]);

    const choose = (value: string) => {
        const next = Number(value);
        setScreen(next);
        try {
            localStorage.setItem(NUMBER_KEY, String(next));
        } catch {
            // Remembering is a convenience; this screen still shows the number chosen.
        }
    };

    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    if (failed && view === null) return <LoadFailed message={failed} onRetry={load} />;
    return (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col p-4 sm:p-8">
            <div className="absolute end-3 top-3 w-36">
                <Select
                    className={TOUCH}
                    aria-label={t("display.screenLabel")}
                    value={String(screen)}
                    onValueChange={choose}
                    options={DISPLAY_SCREENS.map((n) => ({ value: String(n), label: t("display.screen", { no: n }) }))}
                />
            </div>
            {view === null ? (
                <BillSkeleton className="m-auto" />
            ) : view.state === "idle" ? (
                <div className="m-auto flex min-w-0 max-w-full flex-col items-center gap-3 text-center">
                    {view.logo ? <img src={view.logo} alt="" className="max-h-40 max-w-full object-contain" /> : null}
                    <p className="text-2xl text-muted-foreground">{t("display.welcome")}</p>
                    <h1 className="max-w-full break-words text-5xl font-bold">{view.venueName}</h1>
                    {view.footer ? <p className="max-w-2xl whitespace-pre-line break-words text-xl text-muted-foreground">{view.footer}</p> : null}
                </div>
            ) : view.state === "paying" ? (
                <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-4 pt-12">
                    <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-background text-xl" aria-label={view.venueName}>
                        {view.lines.map((line, i) => (
                            <li key={i} className="flex min-w-0 items-baseline gap-4 px-5 py-3">
                                <span className="shrink-0 tabular-nums text-muted-foreground">{line.quantity}x</span>
                                <span className="min-w-0 flex-1 truncate" title={line.name}>{line.name}</span>
                                <span className="shrink-0 tabular-nums">{format.money(line.total, view.currency)}</span>
                            </li>
                        ))}
                    </ul>
                    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xl">
                        <dt>{t("display.total")}</dt>
                        <dd className="text-end font-semibold tabular-nums">{format.money(view.total, view.currency)}</dd>
                        {view.paid > 0 ? (
                            <>
                                <dt className="text-muted-foreground">{t("display.paidSoFar")}</dt>
                                <dd className="text-end tabular-nums text-muted-foreground">{format.money(view.paid, view.currency)}</dd>
                            </>
                        ) : null}
                    </dl>
                    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-3 rounded-lg bg-primary px-5 py-4 text-primary-foreground" aria-live="polite">
                        <span className="text-2xl font-semibold">{t("display.toPay")}</span>
                        <span className="min-w-0 break-all text-5xl font-bold tabular-nums sm:text-6xl">{format.money(view.amount, view.currency)}</span>
                    </div>
                </div>
            ) : (
                <div className="m-auto flex min-w-0 flex-col items-center gap-4 text-center" aria-live="polite">
                    <h1 className="text-5xl font-bold">{t("display.thanks")}</h1>
                    <p className="text-2xl text-muted-foreground">{t("display.paid", { amount: format.money(view.total, view.currency) })}</p>
                    {view.change > 0 ? (
                        <p className="flex flex-col items-center gap-1">
                            <span className="text-xl">{t("display.change")}</span>
                            <span className="min-w-0 break-all text-5xl font-bold tabular-nums sm:text-6xl">{format.money(view.change, view.currency)}</span>
                        </p>
                    ) : null}
                    {view.link && QRCodeSVG ? (
                        <div className="flex flex-col items-center gap-2">
                            <div className="rounded-lg bg-white p-3">
                                <QRCodeSVG value={view.link} size={200} />
                            </div>
                            <p className="text-lg">{t("display.scan")}</p>
                        </div>
                    ) : null}
                </div>
            )}
            {!setupSeen && view?.state === "idle" ? (
                <aside className="mx-auto mt-4 flex w-full max-w-2xl min-w-0 flex-col gap-2 rounded-lg border border-border bg-background p-4 text-sm" aria-labelledby="display-setup-title">
                    <h2 id="display-setup-title" className="font-semibold">{t("display.setup.title")}</h2>
                    <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
                        <li>{t("display.setup.screen")}</li>
                        <li>{t("display.setup.bill")}</li>
                        <li>{t("display.setup.number")}</li>
                    </ul>
                    <Button className={`${TOUCH} self-end`} variant="outline" onClick={dismissSetup}>{t("display.setup.dismiss")}</Button>
                </aside>
            ) : null}
        </div>
    );
}
