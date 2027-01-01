"use client";

/** What services may do on the servers: three rules, and who breaks them today. */

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { CardSkeleton } from "../region-skeletons";
import { AfterPaint } from "@/components/after-paint";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as ui from "@polaris/ui";
import { saveServiceRulesAction, serviceRulesAction, type ServiceRulesState } from "./service-rules-actions";
import {
    MAX_REGISTRIES,
    registryEntry,
    serviceRulesSchema,
    type ServiceRules
} from "@/lib/deploy/service-rules-schema";

const {
    Button,
    Card,
    CardBody,
    cn,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    SettingRow,
    settingType,
    Switch,
    useResetOnOpen
} = ui;

export function ServiceRulesCard({ revision }: { revision: number }) {
    return (
        <AfterPaint
            cacheKey="admin-security-service-rules"
            load={serviceRulesAction}
            persist={false}
            revision={revision}
            skeleton={<CardSkeleton lines={4} />}
        >
            {(state) => <ServiceRulesForm state={state} />}
        </AfterPaint>
    );
}

export function ServiceRulesForm({ state }: { state: ServiceRulesState }) {
    const t = useTranslations("admin");
    const gate = useStepUpGate("lower-security");
    const [shown, setShown] = useState(state);
    const [adding, setAdding] = useState(false);
    const [entry, setEntry] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(adding, () => {
        setEntry("");
        setError(null);
    });
    const { rules, breaking } = shown;
    const typed = entry.trim();
    const valid =
        serviceRulesSchema.safeParse({ ...rules, registries: [typed] }).success &&
        rules.registries.length < MAX_REGISTRIES;
    const listed = typed !== "" && rules.registries.includes(registryEntry(typed));

    async function save(next: ServiceRules): Promise<boolean> {
        const previous = shown;
        setShown({ ...shown, rules: next });
        setBusy(true);
        setError(null);
        const answer = await gate.run(() =>
            saveServiceRulesAction(next).catch((): { state?: ServiceRulesState; error?: string } => ({
                error: t("serviceRules.failed")
            }))
        );
        setBusy(false);
        setShown(answer?.state ?? previous);
        setError(answer?.error ?? null);
        return Boolean(answer?.state);
    }

    async function add() {
        if (!valid || listed || busy) return;
        const next = { ...rules, registries: [...rules.registries, registryEntry(typed)] };
        if (await save(next)) setAdding(false);
    }

    function show(open: boolean) {
        setAdding(open);
        if (!open) gate.cancel();
    }

    const rule = (key: "ownFoldersOnly" | "refuseRoot") => (
        <SettingRow
            id={`service-rules-${key}`}
            label={t(`serviceRules.${key}.label`)}
            hint={t(`serviceRules.${key}.hint`)}
        >
            <Switch
                checked={rules[key]}
                disabled={busy}
                onChange={(on) => void save({ ...rules, [key]: on })}
                aria-label={t(`serviceRules.${key}.label`)}
                aria-describedby={`service-rules-${key}-hint`}
            />
        </SettingRow>
    );

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="min-w-0">
                    <h2 className={settingType.title}>{t("serviceRules.title")}</h2>
                    <p className={settingType.hint}>{t("serviceRules.hint")}</p>
                </div>
                {rule("ownFoldersOnly")}
                {rule("refuseRoot")}
                <div className="flex flex-col gap-2">
                    <SettingRow
                        id="service-rules-registries"
                        label={t("serviceRules.registries.label")}
                        hint={t("serviceRules.registries.hint")}
                    >
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || rules.registries.length >= MAX_REGISTRIES}
                            onClick={() => setAdding(true)}
                        >
                            <Plus className="size-4" />
                            {t("serviceRules.registries.add")}
                        </Button>
                    </SettingRow>
                    {rules.registries.length > 0 ? (
                        <ul className="flex flex-wrap gap-2">
                            {rules.registries.map((one) => (
                                <li
                                    key={one}
                                    className={cn(
                                        settingType.body,
                                        "flex min-w-0 items-center gap-1 rounded-md border border-border ps-2"
                                    )}
                                >
                                    <span className="min-w-0 truncate" title={one}>
                                        {one}
                                    </span>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        disabled={busy}
                                        aria-label={t("serviceRules.registries.remove", { name: one })}
                                        onClick={() =>
                                            void save({
                                                ...rules,
                                                registries: rules.registries.filter((kept) => kept !== one)
                                            })
                                        }
                                    >
                                        <X className="size-4" />
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </div>
                {gate.pending && !adding ? gate.panel : null}
                {error && !adding ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                {breaking.services.length > 0 ? (
                    <div className="flex flex-col gap-2 rounded-md border border-warning-edge p-3">
                        <p className={settingType.body}>{t("serviceRules.breaking.title")}</p>
                        <ul className={cn(settingType.body, "flex flex-col gap-1")}>
                            {breaking.services.map((one) => (
                                <li key={one.id} className="min-w-0 break-words">
                                    <span className="font-medium">
                                        {one.project} / {one.name}
                                    </span>{" "}
                                    <span className="text-muted-foreground">
                                        {t(`serviceRules.breaking.${one.rule}`, { subject: one.subject })}
                                    </span>
                                </li>
                            ))}
                        </ul>
                        {breaking.more ? (
                            <p className={settingType.hint}>{t("serviceRules.breaking.more")}</p>
                        ) : null}
                    </div>
                ) : null}
            </CardBody>
            <Dialog open={adding} onOpenChange={(open) => (busy && !gate.pending ? undefined : show(open))}>
                <DialogContent aria-describedby={undefined} className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("serviceRules.registries.addTitle")}</DialogTitle>
                    </DialogHeader>
                    {gate.pending ? (
                        gate.panel
                    ) : (
                        <form
                            className="flex flex-col gap-4"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void add();
                            }}
                        >
                            <div className="flex flex-col gap-1">
                                <Input
                                    autoFocus
                                    value={entry}
                                    onChange={(event) => setEntry(event.target.value)}
                                    placeholder="ghcr.io/acme"
                                    aria-label={t("serviceRules.registries.addTitle")}
                                    aria-invalid={(typed !== "" && !valid) || undefined}
                                    autoCapitalize="none"
                                    spellCheck={false}
                                />
                                <p className={typed !== "" && !valid ? settingType.error : settingType.hint}>
                                    {listed ? t("serviceRules.registries.listed") : t("serviceRules.invalid")}
                                </p>
                            </div>
                            {error ? (
                                <p role="alert" className={settingType.error}>
                                    {error}
                                </p>
                            ) : null}
                            <div className="flex flex-wrap justify-end gap-2">
                                <Button type="submit" disabled={busy || typed === "" || !valid || listed}>
                                    {t("serviceRules.registries.add")}
                                </Button>
                            </div>
                        </form>
                    )}
                </DialogContent>
            </Dialog>
        </Card>
    );
}
