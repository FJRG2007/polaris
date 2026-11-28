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
import type { PrintOutcome } from "../lib/printing";

type Again = () => Promise<{ ok: true; printed: PrintOutcome } | { ok: false; error: string }>;

export function usePrintNotice() {
    const t = useHospitalityT();
    const toast = useToast();
    return useCallback(
        (title: string, what: "receipt" | "bill", printed: PrintOutcome | null | undefined, again: Again) => {
            const run = async () => {
                const answer = await again().catch(() => null);
                if (!answer) return t("print.slip.failed");
                if (!answer.ok) return answer.error;
                return answer.printed === "printed" ? null : t(`print.slip.${answer.printed}`);
            };
            const body =
                printed === "printed" ? t(`print.order.${what}Printed`)
                : printed === "noPrinter" || printed === "busy" ? t(`print.slip.${printed}`)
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
