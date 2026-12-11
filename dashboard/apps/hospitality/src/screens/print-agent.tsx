"use client";

/**
 * Prints the tickets of the printers plugged into this device, on every
 * hospitality screen it shows, staff or linked device alike: a kitchen ticket
 * fired from a waiter's phone comes out of the USB printer at the till.
 *
 * Nothing runs on a device that holds no printer. One that does asks for its
 * jobs every few seconds (and at once when a test page was just asked for),
 * and says on screen, in a line with the button that fixes it, when a printer
 * stopped taking them - unplugged, switched off, a Bluetooth printer that needs
 * a tap to reconnect, a ticket cut off halfway.
 */

import { TOUCH } from "./touch";
import { Button } from "@polaris/ui";
import { Printer } from "lucide-react";
import { useHospitalityT } from "./i18n";
import { pickBluetooth } from "../device-print/pair";
import { browserEnvironment } from "../device-print/send";
import { useCallback, useEffect, useRef, useState } from "react";
import { printRound, type JobReport } from "../device-print/agent";
import { claimPrintJobsAction, settlePrintJobAction } from "../actions/till";
import { holderId, readPairings, savePairing } from "../device-print/pairings";

/** Ask this device to print what is waiting now, instead of at the next round. */
export const PRINT_NOW_EVENT = "hospitality:print-now";
export const ROUND_MS = 3000;

type Failure = Extract<JobReport, { ok: false }>;

export function PrintAgent() {
    const t = useHospitalityT();
    const [failures, setFailures] = useState<Record<string, Failure>>({});
    const running = useRef(false);
    const holder = useRef<string | null>(null);

    const round = useCallback(async () => {
        if (running.current) return;
        const id = (holder.current ??= holderId());
        if (!id || Object.keys(readPairings()).length === 0) return;
        running.current = true;
        try {
            const reports = await printRound(id, {
                claim: async (h) => {
                    const answer = await claimPrintJobsAction({ holder: h });
                    return answer && answer.ok ? answer.jobs : [];
                },
                settle: async (h, jobId, outcome) => {
                    await settlePrintJobAction({ holder: h, jobId, outcome });
                },
                pairings: readPairings,
                env: browserEnvironment
            });
            if (reports.length === 0) return;
            setFailures((before) => {
                const next = { ...before };
                for (const report of reports) {
                    if (report.ok) delete next[report.printerId];
                    else next[report.printerId] = report;
                }
                return next;
            });
        } catch {
            // The server away: the connection banner says so, and the next round tries again.
        } finally {
            running.current = false;
        }
    }, []);

    useEffect(() => {
        void round();
        const timer = setInterval(() => void round(), ROUND_MS);
        const now = () => void round();
        window.addEventListener(PRINT_NOW_EVENT, now);
        return () => {
            clearInterval(timer);
            window.removeEventListener(PRINT_NOW_EVENT, now);
        };
    }, [round]);

    const shown = Object.values(failures);
    if (shown.length === 0) return null;
    const pairings = readPairings();
    const nameOf = (printerId: string) => {
        const pairing = pairings[printerId];
        return pairing?.transport === "bluetooth" ? pairing.name || t("print.transports.bluetooth") : pairing?.transport === "desktop" ? pairing.osPrinter : t(`print.transports.${pairing?.transport ?? "usb"}`);
    };
    const reconnect = (printerId: string) => {
        const env = browserEnvironment();
        if (!env.bluetooth) return;
        pickBluetooth(env.bluetooth)
            .then((picked) => {
                if (picked) savePairing(printerId, picked.pairing);
                void round();
            })
            .catch(() => undefined);
    };
    return (
        <div role="status" data-print-agent className="flex min-w-0 shrink-0 flex-col gap-1 border-b border-border bg-amber-500/10 px-3 py-1.5">
            {shown.map((failure) => (
                <div key={failure.printerId} className="flex min-w-0 items-center gap-2">
                    <Printer aria-hidden className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-sm" title={failure.outcome === "unknown" ? t("print.agent.uncertain", { name: nameOf(failure.printerId) }) : undefined}>
                        {failure.outcome === "unknown"
                            ? t("print.agent.uncertain", { name: nameOf(failure.printerId) })
                            : t("print.agent.failed", { name: nameOf(failure.printerId), reason: t(`print.agent.reasons.${failure.reason}`) })}
                    </span>
                    {failure.reason === "needs-tap" ? (
                        <Button type="button" size="sm" className={TOUCH} variant="outline" onClick={() => reconnect(failure.printerId)}>
                            {t("print.agent.reconnect", { name: nameOf(failure.printerId) })}
                        </Button>
                    ) : (
                        <Button
                            type="button"
                            size="sm"
                            className={TOUCH}
                            variant="outline"
                            onClick={() => {
                                setFailures((before) => {
                                    const next = { ...before };
                                    delete next[failure.printerId];
                                    return next;
                                });
                                void round();
                            }}
                        >
                            {t("print.agent.retry")}
                        </Button>
                    )}
                </div>
            ))}
        </div>
    );
}
