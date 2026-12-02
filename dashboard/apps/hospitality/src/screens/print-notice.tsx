"use client";

/**
 * What a step that prints tells the person who took it: the step's own
 * message, then whether the paper came out (or why not, in words they can act
 * on), with "Print again" for another copy. The paper never fails the step.
 */

import { useCallback } from "react";
import { Printer } from "lucide-react";
import { useToast } from "@polaris/ui";
import { useHospitalityT } from "./i18n";
import { printKitchenAction } from "../actions/orders";
import type { KitchenOutcome, KitchenPrint, PrintOutcome } from "../lib/printing";

type Again = () => Promise<{ ok: true; printed: PrintOutcome } | { ok: false; error: string }>;

export function usePrintNotice() {
    const t = useHospitalityT();
    const toast = useToast();
    return useCallback(
        (title: string, what: "receipt" | "bill" | "slip", printed: PrintOutcome | null | undefined, again: Again) => {
            const run = async () => {
                const answer = await again().catch(() => null);
                if (!answer) return t("print.slip.failed");
                if (!answer.ok) return answer.error;
                return answer.printed === "printed" || answer.printed === "backup" ? null : t(`print.slip.${answer.printed}`);
            };
            const body =
                printed === "printed" ? (what === "slip" ? t("delivery.slip.printed") : t(`print.order.${what}Printed`))
                : printed === "noPrinter" || printed === "busy" || printed === "backup" ? t(`print.slip.${printed}`)
                : printed === null ? t("print.slip.failed")
                : undefined;
            toast.show({
                title,
                body,
                actions: printed === "noPrinter" ? [] : [{ label: t("print.slip.again"), icon: <Printer aria-hidden />, run }]
            });
        },
        [t, toast]
    );
}

/**
 * The stations a firing failed to print on, and why, in the order they came
 * back. `null` (the printing itself broke) is one failure with no station
 * known: every station is printed again. Paper that came out on a backup
 * printer is not a failure.
 */
export function kitchenFailures(printed: KitchenPrint | null): Array<{ station: string | null; outcome: KitchenOutcome | null }> {
    if (printed === null) return [{ station: null, outcome: null }];
    return Object.entries(printed)
        .filter(([, outcome]) => outcome !== "printed" && outcome !== "backup")
        .map(([station, outcome]) => ({ station, outcome }));
}

/** The stations whose order came out on their printer's backup, so somebody carries it over. */
export function kitchenOnBackup(printed: KitchenPrint | null): string[] {
    return printed === null ? [] : Object.entries(printed).flatMap(([station, outcome]) => (outcome === "backup" ? [station] : []));
}

/**
 * Tells the waiter when the order they just sent did not come out at a
 * station's printer, and offers "Print again" for those stations only. Says
 * nothing when it printed, or when no station that got lines has a printer -
 * unless the station only prints: there the paper is the only way the order
 * reaches anyone, so a missing printer is said too, with "Print again" for
 * once a manager has chosen one.
 * The note stays until dismissed: a kitchen that never got the paper is
 * waiting on it.
 */
export function useKitchenPrintNotice() {
    const t = useHospitalityT();
    const toast = useToast();
    return useCallback(
        (orderId: string, fired: readonly string[], printed: KitchenPrint | null) => {
            if (fired.length === 0) return;
            const name = (station: string) => (station === "kitchen" || station === "bar" ? t(`stations.${station}`) : station);
            const moved = kitchenOnBackup(printed);
            if (moved.length > 0) toast.show({ title: t("print.kitchen.backup", { stations: moved.map(name).join(", ") }) });
            const failed = kitchenFailures(printed);
            if (failed.length === 0) return;
            const named = failed.flatMap((f) => (f.station === null ? [] : [f.station]));
            const why = (outcome: KitchenOutcome | null) =>
                outcome === "busy" ? t("print.slip.busy") : outcome === "noPrinter" ? t("print.kitchen.missing") : outcome === "unset" ? t("print.kitchen.unset") : t("print.kitchen.failed");
            const run = async () => {
                const answer = await printKitchenAction({ orderId, lineIds: fired.slice(0, 200), stations: named.length ? named : undefined }).catch(() => null);
                if (!answer) return t("print.kitchen.failed");
                if (!answer.ok) return answer.error;
                const still = kitchenFailures(answer.printed);
                return still.length === 0 ? null : why(still[0]?.outcome ?? null);
            };
            toast.show({
                title: named.length ? t("print.kitchen.notPrinted", { stations: named.map(name).join(", ") }) : t("print.kitchen.notPrintedAny"),
                body: why(failed[0]?.outcome ?? null),
                life: 0,
                actions: failed.every((f) => f.outcome === "noPrinter") ? [] : [{ label: t("print.kitchen.again"), icon: <Printer aria-hidden />, run }]
            });
        },
        [t, toast]
    );
}
