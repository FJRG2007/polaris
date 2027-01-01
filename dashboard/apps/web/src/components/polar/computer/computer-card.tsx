"use client";

/**
 * The live card of a chat that is using a computer: the last thing Polar saw,
 * which opens large, the step it is on, and Pause, Take over and Stop.
 */

import { useEffect, useState } from "react";
import { computerStepOf } from "@/lib/polar/computer-steps";
import { Dialog, DialogContent, DialogTitle } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ComputerPart } from "@/components/polar/computer/computer-parts";
import { ComputerControls, type ComputerControlsProps } from "@/components/polar/computer/computer-controls";

export function ComputerCard({
    parts,
    ...controls
}: Omit<ComputerControlsProps, "step" | "stepDone"> & { parts: readonly ComputerPart[] }) {
    const t = useTranslations("polar");
    const [image, setImage] = useState<string | null>(null);
    const [large, setLarge] = useState(false);
    const done = parts.filter((part) => part.done).length;
    const last = parts.at(-1);
    const { threadId } = controls;

    useEffect(() => {
        let cancelled = false;
        void fetch(`/api/polar/computer/view?threadId=${encodeURIComponent(threadId)}`)
            .then((response) => (response.ok ? response.json() : null))
            .then((body: { image: string | null } | null) => {
                if (!cancelled) setImage(body?.image ?? null);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [threadId, done]);

    if (!last) return null;
    const source = image ? `data:image/jpeg;base64,${image}` : null;
    return (
        <div className="mb-2 flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card p-2" data-computer-card>
            {source ? (
                <button
                    type="button"
                    className="shrink-0 overflow-hidden rounded-md border border-border"
                    aria-label={t("computer.card.open")}
                    title={t("computer.card.open")}
                    onClick={() => setLarge(true)}
                >
                    <img src={source} alt="" className="h-14 w-24 object-cover" />
                </button>
            ) : null}
            <div className="min-w-0 flex-1">
                <ComputerControls {...controls} step={computerStepOf(last.name, last.input)} stepDone={last.done} />
            </div>
            <Dialog open={large} onOpenChange={setLarge}>
                <DialogContent aria-describedby={undefined} className="max-w-[min(64rem,95vw)]">
                    <DialogTitle>{t("computer.card.title")}</DialogTitle>
                    {source ? <img src={source} alt={t("computer.card.title")} className="max-h-[75vh] w-full object-contain" /> : null}
                </DialogContent>
            </Dialog>
        </div>
    );
}
