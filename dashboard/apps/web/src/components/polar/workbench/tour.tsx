"use client";

/**
 * A short look around the workbench, shown once per person and skippable at
 * any step. Skipping it counts as having seen it.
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
            body: JSON.stringify({ tourSeen: true }),
            // Leaving the page right after is no reason to be shown around again.
            keepalive: true
        }).catch(() => undefined);
    };
    return (
        // Over the sidebar, or the top where there is none: the message box and
        // its buttons stay free, nothing is dimmed and no focus moves.
        <section
            aria-label={t("bench.tour.title")}
            className="fixed end-4 top-28 z-30 w-80 max-w-[calc(100vw-2rem)] lg:bottom-10 lg:end-auto lg:start-12 lg:top-auto lg:w-64 rounded-lg border border-border-strong bg-elevated p-4 text-foreground shadow-popover"
        >
            <div aria-live="polite" className="space-y-1">
                <h2 className="text-sm font-semibold">{t(`bench.tour.${name}.title`)}</h2>
                <p className="text-sm text-muted-foreground">{t(`bench.tour.${name}.body`)}</p>
            </div>
            <div className="mt-3 flex items-center gap-1">
                <span className="me-auto text-xs tabular-nums text-muted-foreground">
                    {t("bench.tour.step", { step: step + 1, total: STEPS.length })}
                </span>
                {last ? null : (
                    <ui.Button size="sm" variant="ghost" onClick={done}>
                        {t("bench.tour.skip")}
                    </ui.Button>
                )}
                <ui.Button size="sm" variant="primary" onClick={last ? done : () => setStep(step + 1)}>
                    {t(last ? "bench.tour.done" : "bench.tour.next")}
                </ui.Button>
            </div>
        </section>
    );
}
