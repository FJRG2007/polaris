"use client";

/**
 * The counter's kiosk: a linked device with the `kiosk` role, left full
 * screen for guests to order for themselves. The venue's menu to take away,
 * the same basket and Send as a table's QR, and then the guest's pickup number
 * to pay with at the till; the order is a takeaway like any other, called on
 * the pickup board when it is ready. A waiter's OK comes first when the venue
 * asks for one. After a while the screen is ready for the next guest.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { ProductCardsSkeleton } from "./skeleton-shapes";
import { Button } from "@polaris/ui";
import type { KioskView, GuestRoundView } from "../lib/self-order";
import type { PublicMenu as Menu } from "../model/public-menu";
import type { GuestRoundInput } from "../model/self-order";
import { readKioskMenuAction, submitKioskRoundAction } from "../actions/self-order";
import { unwrap, useHospitalityLocale, useHospitalityT } from "./i18n";
import { Ordering, type SendAnswer } from "./self-order";
import { guestWords, menuWords } from "./self-order-words";
import { useWakeLock } from "./chime";

/** How long the number stays up before the kiosk is ready for the next guest. */
export const KIOSK_RESET_MS = 45_000;

/** A basket left alone this long belongs to somebody who walked away. */
export const KIOSK_IDLE_MS = 120_000;

/** How often an unattended kiosk that could not load tries again. */
const KIOSK_RETRY_MS = 10_000;

export function KioskScreen() {
    const t = useHospitalityT();
    const locale = useHospitalityLocale();
    const [kiosk, setKiosk] = useState<KioskView | null>(null);
    const [failed, setFailed] = useState(false);
    const [done, setDone] = useState<GuestRoundView | null>(null);
    const words = useMemo(() => guestWords(t), [t]);
    const listWords = useMemo(() => menuWords(t), [t]);
    useWakeLock();

    const load = useCallback(() => {
        unwrap(() => readKioskMenuAction(), t("selfOrder.kiosk.loadFailed"))
            .then((answer) => {
                setKiosk(answer.kiosk);
                setFailed(false);
            })
            .catch(() => setFailed(true));
    }, [t]);
    useEffect(load, [load]);
    useEffect(() => {
        if (!failed) return;
        const timer = setInterval(load, KIOSK_RETRY_MS);
        return () => clearInterval(timer);
    }, [failed, load]);

    useEffect(() => {
        if (!done) return;
        const timer = setTimeout(() => setDone(null), KIOSK_RESET_MS);
        return () => clearTimeout(timer);
    }, [done]);

    const poll = useCallback(async (): Promise<Menu | null> => {
        const answer = await readKioskMenuAction();
        return answer.ok ? answer.kiosk.menu : null;
    }, []);

    const send = useCallback(async (round: GuestRoundInput): Promise<SendAnswer> => {
        const answer = await submitKioskRoundAction(round);
        if (!answer.ok) return { kind: "failed" };
        const result = answer.answer;
        if (result.ok) return { kind: "ok", round: result.round };
        if (result.error === "soldOut") return { kind: "soldOut", soldOut: result.soldOut, unavailable: result.unavailable, invalid: result.invalid };
        return { kind: result.error };
    }, []);

    if (failed) {
        return (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <p role="alert" className="text-lg">{t("selfOrder.kiosk.loadFailed")}</p>
                <Button className="min-h-12" onClick={load}>{t("actions.retry")}</Button>
            </div>
        );
    }
    if (!kiosk) {
        return (
            <ProductCardsSkeleton count={6} tall className="p-4 sm:grid-cols-3" />
        );
    }
    if (done) {
        return (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center" data-kiosk-done>
                <p className="text-xl">{words.sent}</p>
                <p className="text-sm text-muted-foreground">{t("selfOrder.kiosk.number")}</p>
                <p className="text-7xl font-bold tabular-nums">{done.pickupNo ?? ""}</p>
                <p className="text-lg">{t("selfOrder.kiosk.payAtTill")}</p>
                <Button className="min-h-14 px-8 text-lg" onClick={() => setDone(null)}>{t("selfOrder.kiosk.again")}</Button>
            </div>
        );
    }
    return (
        <div className="flex min-h-0 min-w-0 flex-1 justify-center overflow-y-auto px-4 py-4" data-kiosk>
            <div className="flex w-full max-w-3xl min-w-0 flex-col gap-2">
                <h1 className="text-2xl font-semibold">{t("selfOrder.kiosk.title")}</h1>
                <Ordering
                    slug=""
                    initial={kiosk.menu}
                    language={kiosk.menu.venue.baseLanguage}
                    locale={locale}
                    menuWords={listWords}
                    words={words}
                    storageKey="hospitality:kiosk"
                    poll={poll}
                    send={send}
                    onSent={setDone}
                    askName={false}
                    idleClearMs={KIOSK_IDLE_MS}
                    top={<p className="text-sm text-muted-foreground">{t("selfOrder.kiosk.payAtTill")}</p>}
                />
            </div>
        </div>
    );
}
