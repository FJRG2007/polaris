"use client";

/** The size of the machines an environment runs, and when they pause. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Cpu } from "lucide-react";
import { SizeFields, typedSize } from "./machine-section";
import type { SizeChoice } from "@/lib/agents/machine/size";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as actions from "@/app/(app)/polar/settings/environments-actions";

interface Draft {
    choice: SizeChoice;
    cpus: string;
    memory: string;
    idle: string;
    hours: string;
}

export function EnvironmentMachineButton({ environmentId, name }: { environmentId: string; name: string }) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const typed = draft ? typedSize(draft.choice, draft.cpus, draft.memory) : null;

    const show = async () => {
        setOpen(true);
        setDraft(null);
        setError("");
        const result = await actions
            .readEnvironmentMachine(environmentId)
            .catch(() => ({ ok: false as const, error: t("machine.errors.unreadable") }));
        if (!result.ok) return setError(result.error);
        const { size, cpus, memoryMb, idlePauseMinutes, mostHours } = result.value;
        setDraft({
            choice: size,
            cpus: cpus === null ? "" : String(cpus),
            memory: memoryMb === null ? "" : String(memoryMb / 1024),
            idle: idlePauseMinutes === null ? "" : String(idlePauseMinutes),
            hours: mostHours === null ? "" : String(mostHours)
        });
    };

    const save = async () => {
        if (!draft || !typed) return;
        setBusy(true);
        setError("");
        const result = await actions
            .saveEnvironmentMachine(environmentId, {
                ...typed,
                idlePauseMinutes: draft.idle.trim() === "" ? null : Number(draft.idle),
                mostHours: draft.hours.trim() === "" ? null : Number(draft.hours)
            })
            .catch(() => ({ ok: false as const, error: t("machine.errors.failed") }));
        setBusy(false);
        if (!result.ok) return setError(result.error);
        setOpen(false);
        toast.show({ title: t("environments.saved", { name }) });
    };

    return (
        <>
            <ui.Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("machine.title")}
                title={t("machine.title")}
                onClick={() => void show()}
            >
                <Cpu className="size-4 shrink-0" />
            </ui.Button>
            <ui.Dialog open={open} onOpenChange={setOpen}>
                <ui.DialogContent>
                    <ui.DialogHeader>
                        <ui.DialogTitle>{t("machine.environment.title", { name })}</ui.DialogTitle>
                        <ui.DialogDescription>{t("machine.environment.hint")}</ui.DialogDescription>
                    </ui.DialogHeader>
                    {draft ? (
                        <div className="flex min-w-0 flex-col gap-3">
                            <SizeFields
                                choice={draft.choice}
                                cpus={draft.cpus}
                                memory={draft.memory}
                                ceiling={null}
                                onChoice={(choice) => setDraft({ ...draft, choice })}
                                onCpus={(cpus) => setDraft({ ...draft, cpus })}
                                onMemory={(memory) => setDraft({ ...draft, memory })}
                            />
                            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                                {t("machine.environment.idle")}
                                <ui.Input
                                    type="number"
                                    inputMode="numeric"
                                    min={0}
                                    value={draft.idle}
                                    placeholder={t("machine.size.default")}
                                    onChange={(event) => setDraft({ ...draft, idle: event.target.value })}
                                />
                            </label>
                            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                                {t("machine.environment.hours")}
                                <ui.Input
                                    type="number"
                                    inputMode="numeric"
                                    min={0}
                                    value={draft.hours}
                                    placeholder={t("machine.size.default")}
                                    onChange={(event) => setDraft({ ...draft, hours: event.target.value })}
                                />
                            </label>
                        </div>
                    ) : error ? null : (
                        <ui.Skeleton className="h-24 w-full" />
                    )}
                    {error ? (
                        <p role="alert" className="text-xs text-danger">
                            {error}
                        </p>
                    ) : null}
                    <ui.DialogFooter>
                        <ui.Button variant="outline" onClick={() => setOpen(false)}>
                            {t("machine.environment.cancel")}
                        </ui.Button>
                        <ui.Button disabled={busy || !typed} onClick={() => void save()}>
                            {t("machine.environment.save")}
                        </ui.Button>
                    </ui.DialogFooter>
                </ui.DialogContent>
            </ui.Dialog>
        </>
    );
}
