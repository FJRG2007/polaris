"use client";

/** The button on a task that gives it to one of the person's Polar agents. */

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { GiveTaskDialog } from "@/components/polar/agents-bench/give-task-dialog";

export function GiveToPolar({ taskId }: { taskId: string }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                size="sm"
                variant="ghost"
                aria-label={t("alwaysOn.give.title")}
                onClick={() => setOpen(true)}
            >
                <Sparkles className="size-4" />
                <span className="hidden sm:inline">{t("alwaysOn.give.polar")}</span>
            </Button>
            {open ? <GiveTaskDialog taskId={taskId} open onOpenChange={setOpen} /> : null}
        </>
    );
}
