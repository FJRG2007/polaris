"use client";

/** How to play, a step at a time; offered by itself on the first visit. */

import { useArcadeT } from "../i18n";
import { useEffect, useState } from "react";
import type { LiveKind } from "../../lib/live/types";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@polaris/ui";

export const TUTORIAL_STEPS = {
    tidepool: ["swim", "eat", "split", "hazards"],
    fireflies: ["gather", "toads", "flare", "together"],
    snake: ["steer", "seeds", "crash", "rivals"]
} as const;

export function LiveTutorial({
    kind,
    open,
    onOpenChange
}: {
    kind: LiveKind;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useArcadeT();
    const [at, setAt] = useState(0);
    const steps = TUTORIAL_STEPS[kind];
    useEffect(() => {
        const seen = `polaris.arcade.live-tutorial.${kind}`;
        try {
            if (localStorage.getItem(seen)) return;
            localStorage.setItem(seen, "1");
        } catch {
            return;
        }
        onOpenChange(true);
        // Offered once, when the game is first opened
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kind]);
    useEffect(() => {
        if (open) setAt(0);
    }, [open]);
    const step = steps[at] ?? steps[0];
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[85vh] max-w-md flex-col gap-4 overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{t("live.howTo")}</DialogTitle>
                    <DialogDescription>
                        {t("live.step", { at: at + 1, total: steps.length })}
                    </DialogDescription>
                </DialogHeader>
                <p className="text-sm">{t(`live.tutorial.${step}`)}</p>
                <div className="flex flex-wrap justify-end gap-2">
                    {at > 0 && (
                        <Button variant="outline" onClick={() => setAt(at - 1)}>
                            {t("live.previous")}
                        </Button>
                    )}
                    <Button
                        onClick={() => (at + 1 < steps.length ? setAt(at + 1) : onOpenChange(false))}
                    >
                        {t(at + 1 < steps.length ? "live.next" : "live.done")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
