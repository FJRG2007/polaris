"use client";

/**
 * Admin > Security, a second administrator for the changes that could hand
 * somebody the instance: the switch, what waits for an answer, and what was
 * decided lately.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CardSkeleton } from "../region-skeletons";
import { AfterPaint } from "@/components/after-paint";
import { fieldLabel, fieldValue } from "./held-words";
import { RelativeTime } from "@/components/relative-time";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Feedback } from "@/app/(app)/account/security/setting-card";
import { Button, Card, CardBody, cn, Select, settingType, Switch } from "@polaris/ui";
import {
    HELD_HOURS,
    KIND_KEYS,
    type HeldChangeView,
    type SecondPersonState
} from "@/lib/second-person/kinds";
import {
    decideHeldChangeAction,
    saveSecondPersonAction,
    secondPersonStateAction,
    withdrawHeldChangeAction
} from "./second-person-actions";

type Result = { error?: string; ok?: string } | null;

export function SecondPersonCard({ revision }: { revision: number }) {
    return (
        <div id="second-person" className="scroll-mt-4">
            <AfterPaint
                cacheKey="admin-security-second-person"
                load={secondPersonStateAction}
                persist={false}
                revision={revision}
                skeleton={<CardSkeleton lines={3} />}
            >
                {(state) => <SecondPerson state={state} />}
            </AfterPaint>
        </div>
    );
}

export function SecondPerson({ state }: { state: SecondPersonState }) {
    const t = useTranslations("admin");
    const router = useRouter();
    const gate = useStepUpGate("lower-security");
    const [settings, setSettings] = useState(state.settings);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<Result>(null);
    const waiting = state.changes.filter((change) => change.status === "pending");
    const decided = state.changes.filter((change) => change.status !== "pending");

    async function save(next: SecondPersonState["settings"]) {
        const previous = settings;
        setSettings(next);
        setBusy(true);
        setResult(null);
        const answer: Result = await gate.run(() =>
            saveSecondPersonAction(next).catch((): { error?: string; ok?: string } => ({
                error: t("security.errors.saveFailed")
            }))
        );
        setBusy(false);
        setResult(answer);
        if (!answer || answer.error) setSettings(previous);
        router.refresh();
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("secondPerson.title")}</h2>
                        <p className={settingType.hint}>{t("secondPerson.hint")}</p>
                    </div>
                    <Switch
                        checked={settings.enabled}
                        disabled={busy}
                        onChange={(enabled) => void save({ ...settings, enabled })}
                        aria-label={t("secondPerson.title")}
                    />
                </div>
                {settings.enabled ? (
                    <>
                        <label
                            className={cn(
                                settingType.body,
                                "flex flex-wrap items-center justify-between gap-2"
                            )}
                        >
                            <span className="min-w-0">{t("secondPerson.hours.label")}</span>
                            <Select
                                className="w-32"
                                disabled={busy}
                                value={String(settings.hours)}
                                aria-label={t("secondPerson.hours.label")}
                                options={HELD_HOURS.map((hours) => ({
                                    value: String(hours),
                                    label: t("secondPerson.hours.value", { days: hours / 24 })
                                }))}
                                onValueChange={(value) => {
                                    const hours = HELD_HOURS.find((one) => String(one) === value);
                                    if (hours) void save({ ...settings, hours });
                                }}
                            />
                        </label>
                        {state.approvers === 0 ? (
                            <p className={cn(settingType.small, "text-warning-ink")}>
                                {t("secondPerson.nobody")}
                            </p>
                        ) : null}
                    </>
                ) : null}
                <Feedback error={result?.error} ok={result?.ok} />
                {settings.enabled || waiting.length > 0 ? (
                    <section className="flex flex-col gap-2">
                        <h3 className={cn(settingType.body, "font-medium")}>
                            {t("secondPerson.waiting")}
                        </h3>
                        {waiting.length === 0 ? (
                            <p className={settingType.hint}>{t("secondPerson.nothing")}</p>
                        ) : (
                            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                                {waiting.map((change) => (
                                    <Waiting key={change.id} change={change} />
                                ))}
                            </ul>
                        )}
                    </section>
                ) : null}
                {decided.length > 0 ? (
                    <section className="flex flex-col gap-2">
                        <h3 className={cn(settingType.body, "font-medium")}>
                            {t("secondPerson.recent")}
                        </h3>
                        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                            {decided.map((change) => (
                                <li key={change.id} className="flex flex-col gap-1 p-3">
                                    <Heading change={change} />
                                    <p className={settingType.hint}>
                                        {t(`secondPerson.status.${change.status}`, {
                                            name: change.decidedBy ?? ""
                                        })}{" "}
                                        <RelativeTime iso={change.decidedAt ?? change.expiresAt} />
                                    </p>
                                    {change.error ? (
                                        <p className={settingType.error}>{change.error}</p>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    </section>
                ) : null}
            </CardBody>
            {gate.dialog}
        </Card>
    );
}

function Heading({ change }: { change: HeldChangeView }) {
    const t = useTranslations("admin");
    return (
        <p className={cn(settingType.body, "break-words font-medium")}>
            {t(`secondPerson.kinds.${KIND_KEYS[change.kind]}`, { account: change.target ?? "" })}
        </p>
    );
}

function Waiting({ change }: { change: HeldChangeView }) {
    const t = useTranslations("admin");
    const tc = useTranslations("components");
    const router = useRouter();
    const gate = useStepUpGate("second-person");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const words = { t, tc };

    async function answer(act: () => Promise<{ error?: string }>) {
        setBusy(true);
        setError(null);
        const result = await gate.run(() =>
            act().catch((): { error?: string } => ({ error: t("security.errors.saveFailed") }))
        );
        setBusy(false);
        // Null: they backed out of proving who they are.
        if (!result) return;
        if (result.error) setError(result.error);
        router.refresh();
    }

    return (
        <li className="flex flex-col gap-2 p-3">
            <div className="min-w-0">
                <Heading change={change} />
                <p className={settingType.hint}>
                    {change.own
                        ? t("secondPerson.byYou")
                        : t("secondPerson.by", { name: change.requestedBy })}{" "}
                    <RelativeTime iso={change.createdAt} />
                    {". "}
                    {t("secondPerson.expires")}{" "}
                    <RelativeTime iso={change.expiresAt} tense="future" />
                </p>
            </div>
            {change.details.length > 0 ? (
                <dl className={cn(settingType.small, "flex flex-col gap-1")}>
                    {change.details.map((detail) => (
                        <div key={detail.field} className="min-w-0 break-words">
                            <dt className="inline text-muted-foreground">
                                {fieldLabel(detail.field, change.kind, words)}
                                {": "}
                            </dt>
                            <dd className="inline">
                                {t("secondPerson.fromTo", {
                                    from: fieldValue(detail, detail.from, words),
                                    to: fieldValue(detail, detail.to, words)
                                })}
                            </dd>
                        </div>
                    ))}
                </dl>
            ) : null}
            {error ? <p className={settingType.error}>{error}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
                {change.own ? (
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void answer(() => withdrawHeldChangeAction(change.id))}
                    >
                        {t("secondPerson.withdraw")}
                    </Button>
                ) : (
                    <>
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                                void answer(() => decideHeldChangeAction(change.id, false))
                            }
                        >
                            {t("secondPerson.reject")}
                        </Button>
                        <Button
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                                void answer(() => decideHeldChangeAction(change.id, true))
                            }
                        >
                            {t("secondPerson.approve")}
                        </Button>
                    </>
                )}
            </div>
            {gate.dialog}
        </li>
    );
}
