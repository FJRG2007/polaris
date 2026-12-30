"use client";

/** The apps this account is suspended from, and the form that suspends it. */

import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { BAN_LENGTHS, banLengthOptions } from "../ban-lengths";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, Input, Select, Skeleton, cn, settingType } from "@polaris/ui";
import {
    liftSuspensionAction,
    loadSuspensionsAction,
    suspendFromAppAction,
    type SuspensionRow,
    type SuspensionView
} from "./suspensions-actions";

export function SuspensionsCard({ userId }: { userId: string }) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const format = useDisplayFormat();
    const [confirm, confirmElement] = useConfirm();
    const [view, setView] = useState<SuspensionView | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [app, setApp] = useState("");
    const [scope, setScope] = useState("");
    const [minutes, setMinutes] = useState(String(BAN_LENGTHS[1].minutes));
    const [reason, setReason] = useState("");

    const load = useCallback(async () => {
        try {
            const result = await loadSuspensionsAction(userId);
            if (result.view) setView(result.view);
            setError(result.error ?? "");
        } catch {
            setError(t("accessLimits.failed"));
        }
    }, [userId, t]);

    useEffect(() => {
        void load();
    }, [load]);

    async function write(action: () => Promise<{ error?: string }>): Promise<boolean> {
        setBusy(true);
        let failure = "";
        try {
            failure = (await action()).error ?? "";
            if (!failure) await load();
        } catch {
            failure = t("accessLimits.failed");
        }
        setBusy(false);
        setError(failure);
        return !failure;
    }

    const picked = view?.apps.find((entry) => entry.app === app);

    function nameOf(row: SuspensionRow): string {
        const entry = view?.apps.find((one) => one.app === row.app);
        const part = entry?.scopes.find((one) => one.id === row.scope)?.label;
        const name = entry?.name ?? row.app;
        return part ? `${name} - ${part}` : name;
    }

    async function lift(row: SuspensionRow) {
        const ok = await confirm({
            title: t("appLimits.suspensions.liftTitle", { app: nameOf(row) }),
            description: t("appLimits.suspensions.liftDescription"),
            confirmLabel: t("appLimits.suspensions.lift"),
            cancelLabel: tc("actions.cancel")
        });
        if (ok) await write(() => liftSuspensionAction({ userId, id: row.id }));
    }

    async function suspend() {
        if (!app) return;
        const done = await write(() =>
            suspendFromAppAction({ userId, app, scope, minutes: Number(minutes), reason })
        );
        if (!done) return;
        setApp("");
        setScope("");
        setReason("");
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div>
                    <h2 className="text-sm font-medium">{t("appLimits.suspensions.title")}</h2>
                    <p className={cn(settingType.body, "mt-1 text-muted-foreground")}>
                        {t("appLimits.suspensions.hint")}
                    </p>
                </div>
                {error && (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                )}
                {view === null ? (
                    !error && <Skeleton className="h-10 w-full" />
                ) : view.admin ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("appLimits.suspensions.noAdmins")}
                    </p>
                ) : (
                    <>
                        {view.active.length === 0 ? (
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {t("appLimits.suspensions.none")}
                            </p>
                        ) : (
                            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                                {view.active.map((row) => (
                                    <li
                                        key={row.id}
                                        className="flex flex-wrap items-center gap-2 px-3 py-2"
                                    >
                                        <span className="min-w-0 flex-[1_1_12rem]">
                                            <span className={cn(settingType.body, "block break-words")}>
                                                {nameOf(row)}
                                            </span>
                                            <span className={cn(settingType.hint, "block")}>
                                                {row.until
                                                    ? t("appLimits.suspensions.until", {
                                                          time: format.dateTime(row.until)
                                                      })
                                                    : t("appLimits.suspensions.untilLifted")}
                                            </span>
                                            {row.reason && (
                                                <span
                                                    className={cn(
                                                        settingType.hint,
                                                        "block break-words"
                                                    )}
                                                >
                                                    {row.reason}
                                                </span>
                                            )}
                                        </span>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled={busy}
                                            onClick={() => void lift(row)}
                                        >
                                            {t("appLimits.suspensions.lift")}
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <form
                            className="flex min-w-0 flex-col gap-2"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void suspend();
                            }}
                        >
                            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
                                <Select
                                    aria-label={t("appLimits.suspensions.app")}
                                    placeholder={t("appLimits.suspensions.app")}
                                    value={app}
                                    disabled={busy}
                                    onValueChange={(next) => {
                                        setApp(next);
                                        setScope("");
                                    }}
                                    options={view.apps.map((entry) => ({
                                        value: entry.app,
                                        label: entry.name
                                    }))}
                                />
                                {picked && picked.scopes.length > 0 && (
                                    <Select
                                        aria-label={t("appLimits.suspensions.scope")}
                                        value={scope || "all"}
                                        disabled={busy}
                                        onValueChange={(next) => setScope(next === "all" ? "" : next)}
                                        options={[
                                            {
                                                value: "all",
                                                label: t("appLimits.suspensions.wholeApp")
                                            },
                                            ...picked.scopes.map((entry) => ({
                                                value: entry.id,
                                                label: entry.label
                                            }))
                                        ]}
                                    />
                                )}
                                <Select
                                    aria-label={t("appLimits.suspensions.length")}
                                    value={minutes}
                                    disabled={busy}
                                    onValueChange={setMinutes}
                                    options={banLengthOptions(t)}
                                />
                            </div>
                            <Input
                                value={reason}
                                maxLength={500}
                                disabled={busy}
                                aria-label={t("appLimits.suspensions.reason")}
                                placeholder={t("appLimits.suspensions.reason")}
                                onChange={(event) => setReason(event.target.value)}
                            />
                            <Button
                                type="submit"
                                size="sm"
                                variant="danger"
                                className="self-start"
                                disabled={busy || !app}
                            >
                                {t("appLimits.suspensions.submit")}
                            </Button>
                        </form>
                    </>
                )}
            </CardBody>
            {confirmElement}
        </Card>
    );
}
