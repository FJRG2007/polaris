"use client";

/**
 * A short look around the workbench, shown once per person and skippable at
 * any step. Closing it any way counts as having seen it.
 */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

const STEPS = ["tabs", "panes", "palette", "files"] as const;

export function WorkbenchTour() {
    const t = useTranslations("polar");
    const [step, setStep] = useState<number | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        fetch("/api/polar/preferences", { signal: controller.signal })
            .then((response) => (response.ok ? response.json() : null))
            .then((data: { tourSeen?: unknown } | null) => {
                if (data?.tourSeen === false) setStep(0);
            })
            // Not knowing is not a reason to interrupt.
            .catch(() => undefined);
        return () => controller.abort();
    }, []);

    if (step === null) return null;
    const name = STEPS[step]!;
    const last = step === STEPS.length - 1;
    const done = () => {
        setStep(null);
        void fetch("/api/polar/preferences", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ tourSeen: true })
        }).catch(() => undefined);
    };
    return (
        <ui.Dialog open onOpenChange={(open) => !open && done()}>
            <ui.DialogContent className="max-w-sm">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t(`bench.tour.${name}.title`)}</ui.DialogTitle>
                    <ui.DialogDescription>{t(`bench.tour.${name}.body`)}</ui.DialogDescription>
                </ui.DialogHeader>
                <ui.DialogFooter>
                    <span className="me-auto self-center text-xs tabular-nums text-muted-foreground">
                        {t("bench.tour.step", { step: step + 1, total: STEPS.length })}
                    </span>
                    {last ? null : (
                        <ui.Button variant="ghost" onClick={done}>
                            {t("bench.tour.skip")}
                        </ui.Button>
                    )}
                    <ui.Button variant="primary" onClick={last ? done : () => setStep(step + 1)}>
                        {t(last ? "bench.tour.done" : "bench.tour.next")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
