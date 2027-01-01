"use client";

/**
 * Which saved machine a new task starts on, beside the environment under
 * Code's composer. Nothing saved, nothing shown.
 */

import * as ui from "@polaris/ui";
import { Save } from "lucide-react";
import { useEffect, useState } from "react";
import { readPoll } from "@/lib/poll-fetch";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { SavedMachineView } from "@/lib/agents/machine/saved";

const ROUTE = "/api/polar/code/machine";
/** The pick's own value for the standard machine. */
export const STANDARD_MACHINE = "standard";

let listCache: SavedMachineView[] = [];

/** The person's saved machines: the last list at once, then a fresh read. */
export function useSavedMachines(enabled: boolean): SavedMachineView[] {
    const [list, setList] = useState<SavedMachineView[]>(() => listCache);
    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        readPoll<{ saved?: SavedMachineView[] }>(ROUTE, { only: "saved" }, controller.signal)
            .then((answer) => {
                if (!answer.saved) return;
                listCache = answer.saved.filter((entry) => entry.ready);
                setList(listCache);
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, [enabled]);
    return list;
}

export function SavedMachinePicker({
    saved,
    value,
    onChange,
    disabled
}: {
    saved: readonly SavedMachineView[];
    value: string;
    onChange: (value: string) => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    if (saved.length === 0) return null;
    return (
        <div className="flex min-w-0 max-w-56 items-center gap-1">
            <Save className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <ui.Select
                value={saved.some((entry) => entry.id === value) ? value : STANDARD_MACHINE}
                onValueChange={onChange}
                options={[
                    { value: STANDARD_MACHINE, label: t("machine.pick.standard") },
                    ...saved.map((entry) => ({ value: entry.id, label: entry.name }))
                ]}
                disabled={disabled}
                aria-label={t("machine.pick.label")}
                className="h-7 min-w-0 border-transparent bg-transparent px-1.5 text-xs"
            />
        </div>
    );
}
