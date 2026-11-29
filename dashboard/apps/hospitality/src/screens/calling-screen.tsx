"use client";

/**
 * The calling screen of a takeaway counter: numbers being prepared on one side,
 * numbers ready to collect on the other, newest call first and chimed once.
 * Staff tap a ready number when it is handed over; the tap can be undone from
 * the toast for a few seconds instead of asking first.
 */

import { TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { BellRing, ChefHat } from "lucide-react";
import { useHospitalityLive } from "./live-client";
import { Skeleton, cn, useToast } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CallingBoard, CallingNumber } from "../model/pickup";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { useDeviceCan } from "./device-grants";
import { collectOrderAction, readCallingAction } from "../actions/orders";

/** A short two-note chime made in the browser: no sound file to ship or to fail to load. */
function chime(): void {
    try {
        const audio = new AudioContext();
        [880, 1320].forEach((frequency, i) => {
            const tone = audio.createOscillator();
            const gain = audio.createGain();
            const at = audio.currentTime + i * 0.25;
            tone.frequency.value = frequency;
            gain.gain.setValueAtTime(0.2, at);
            gain.gain.exponentialRampToValueAtTime(0.001, at + 0.4);
            tone.connect(gain).connect(audio.destination);
            tone.start(at);
            tone.stop(at + 0.45);
        });
        setTimeout(() => void audio.close(), 1_000);
    } catch {
        // No audio here (blocked until a first tap, or none at all): the screen still shows the number.
    }
}

export function CallingScreen() {
    const t = useHospitalityT();
    const toast = useToast();
    const [venueId, setVenueId] = useState<string | null>(null);
    const [board, setBoard] = useState<CallingBoard | null>(() => readCache<CallingBoard>("calling"));
    const [failed, setFailed] = useState<string | null>(null);
    // The guest-facing board shows the numbers; marking one collected is staff work.
    const mayCollect = useDeviceCan("pickup");
    const shown = useRef(board);
    shown.current = board;
    /** Numbers already called on this screen, so only a new call chimes. */
    const heard = useRef<Set<string> | null>(null);

    const load = useCallback(() => {
        unwrap(() => readCallingAction({ venueId: readCache<string>("venue") }), t("errors.loadFailed"))
            .then((answer) => {
                setVenueId(answer.venueId);
                setFailed(null);
                const ready = new Set(answer.board.ready.map((x) => x.orderId));
                if (heard.current && [...ready].some((id) => !heard.current!.has(id))) chime();
                heard.current = ready;
                setBoard(answer.board);
                writeCache("calling", answer.board);
            })
            .catch((caught: Error) => (shown.current === null ? setFailed(caught.message) : toast.show({ title: t("errors.loadFailed"), body: caught.message })));
    }, [t, toast]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);
    // A call older than half an hour leaves on its own: look again now and then even with nothing new.
    useEffect(() => {
        const timer = setInterval(load, 60_000);
        return () => clearInterval(timer);
    }, [load]);

    const collect = (n: CallingNumber) => {
        const before = board;
        setBoard((b) => b && { ...b, ready: b.ready.filter((x) => x.orderId !== n.orderId) });
        unwrap(() => collectOrderAction({ orderId: n.orderId, collected: true }), t("errors.saveFailed"))
            .then(() =>
                toast.show({
                    key: `collected:${n.orderId}`,
                    title: t("calling.collected", { no: n.no }),
                    life: 8_000,
                    actions: [
                        {
                            label: t("orders.undo"),
                            run: async () => {
                                const answer = await collectOrderAction({ orderId: n.orderId, collected: false });
                                load();
                                return answer.ok ? null : answer.error;
                            }
                        }
                    ]
                })
            )
            .catch((caught: Error) => {
                setBoard(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    if (failed && board === null) return <LoadFailed message={failed} onRetry={load} />;
    return (
        <div className="grid min-h-0 min-w-0 flex-1 gap-4 p-4 sm:p-6 md:grid-cols-2">
            <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-4 sm:p-6" aria-labelledby="calling-preparing">
                <h2 id="calling-preparing" className="flex min-w-0 items-center gap-2 text-xl font-semibold">
                    <ChefHat className="size-6 shrink-0" aria-hidden />
                    <span className="truncate">{t("calling.preparing")}</span>
                </h2>
                {board === null ? (
                    <Skeleton className="h-32" />
                ) : board.preparing.length === 0 ? (
                    <p className="text-muted-foreground">{t("calling.nonePreparing")}</p>
                ) : (
                    <ul className="flex flex-wrap gap-3">
                        {board.preparing.map((n) => (
                            <li key={n.orderId} className="min-w-20 rounded-lg border border-border bg-surface px-4 py-2 text-center text-4xl font-bold tabular-nums">{n.no}</li>
                        ))}
                    </ul>
                )}
            </section>
            <section className="flex min-w-0 flex-col gap-3 rounded-lg border-2 border-green-600 bg-green-50 p-4 sm:p-6 dark:bg-green-950/30" aria-labelledby="calling-ready" aria-live="polite">
                <h2 id="calling-ready" className="flex min-w-0 items-center gap-2 text-xl font-semibold text-green-900 dark:text-green-200">
                    <BellRing className="size-6 shrink-0" aria-hidden />
                    <span className="truncate">{t("calling.ready")}</span>
                </h2>
                {board === null ? (
                    <Skeleton className="h-32" />
                ) : board.ready.length === 0 ? (
                    <p className="text-muted-foreground">{t("calling.noneReady")}</p>
                ) : (
                    <ul className="flex flex-wrap gap-3">
                        {board.ready.map((n, i) => (
                            <li key={n.orderId}>
                                <button
                                    type="button"
                                    className={cn(TOUCH, "min-w-24 rounded-lg bg-green-700 px-5 py-3 text-center font-bold tabular-nums text-white", i === 0 ? "text-6xl" : "text-5xl")}
                                    aria-label={t("calling.collect", { no: n.no })}
                                    title={t("calling.collectHint")}
                                    disabled={!mayCollect}
                                    onClick={() => collect(n)}
                                >
                                    {n.no}
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}
