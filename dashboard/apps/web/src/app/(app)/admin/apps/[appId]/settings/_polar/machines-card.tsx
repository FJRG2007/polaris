"use client";

/** The most a Code machine takes, and when an unused one pauses. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import { setMachinesAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface MachineSettings {
    readonly cpus: string;
    readonly memoryGb: string;
    readonly idlePauseMinutes: string;
    readonly mostHours: string;
    readonly sharedPreviews: boolean;
}

const numberOrNull = (text: string): number | null => (text.trim() === "" ? null : Number(text));

export function MachinesCard({ values }: { values: MachineSettings }) {
    const t = useTranslations("admin");
    const toast = ui.useToast();
    const [draft, setDraft] = useState(values);
    const [saved, setSaved] = useState(values);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const changed = (Object.keys(draft) as (keyof MachineSettings)[]).some((key) => draft[key] !== saved[key]);

    const save = async () => {
        setBusy(true);
        setError(null);
        const done = await runAction(
            () =>
                setMachinesAction({
                    cpus: numberOrNull(draft.cpus),
                    memoryGb: numberOrNull(draft.memoryGb),
                    idlePauseMinutes: numberOrNull(draft.idlePauseMinutes),
                    mostHours: numberOrNull(draft.mostHours),
                    sharedPreviews: draft.sharedPreviews
                }),
            setError
        );
        setBusy(false);
        if (!done) return;
        if (done.error) return setError(done.error);
        setSaved(draft);
        toast.show({ title: t("agents.machines.saved") });
    };

    const field = (key: Exclude<keyof MachineSettings, "sharedPreviews">, placeholder: string, step: number) => (
        <label className="flex min-w-0 flex-col gap-1">
            <span className={ui.settingType.small}>{t(`agents.machines.${key}`)}</span>
            <ui.Input
                type="number"
                inputMode="decimal"
                min={0}
                step={step}
                placeholder={placeholder}
                value={draft[key]}
                onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
            />
        </label>
    );

    return (
        <ui.Card>
            <ui.CardBody className="space-y-3">
                <div className="space-y-1">
                    <p className={ui.cn(ui.settingType.body, "font-medium")}>{t("agents.machines.title")}</p>
                    <p className={ui.settingType.hint}>{t("agents.machines.hint")}</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                    {field("cpus", "2", 0.25)}
                    {field("memoryGb", "4", 0.5)}
                    {field("idlePauseMinutes", "0", 1)}
                    {field("mostHours", "0", 1)}
                </div>
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className={ui.cn(ui.settingType.small, "min-w-0")}>{t("agents.machines.sharedPreviews")}</span>
                    <ui.Switch
                        aria-label={t("agents.machines.sharedPreviews")}
                        checked={draft.sharedPreviews}
                        onChange={(sharedPreviews) => setDraft({ ...draft, sharedPreviews })}
                    />
                </div>
                {error ? <p className={ui.settingType.error}>{error}</p> : null}
                {changed ? (
                    <ui.Button size="sm" disabled={busy} onClick={() => void save()}>
                        {t("agents.machines.save")}
                    </ui.Button>
                ) : null}
            </ui.CardBody>
        </ui.Card>
    );
}
