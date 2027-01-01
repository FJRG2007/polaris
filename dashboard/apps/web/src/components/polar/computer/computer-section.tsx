"use client";

/**
 * Polar on the person's computers, in Polar's settings: how they want it to
 * work, and which apps each computer lets it use. An app can be removed from
 * here; allowing one happens only at the computer.
 */

import { Button } from "@polaris/ui";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ComputerSettingsForm, useComputerSettings } from "@/components/polar/computer/computer-settings-form";

interface ComputerApps {
    id: string;
    name: string;
    apps: { key: string; name: string; answer: "always" | "deny" }[] | null;
}

const URL = "/api/polar/computer/apps";

export function ComputerSection() {
    const t = useTranslations("polar");
    const settings = useComputerSettings();
    const [computers, setComputers] = useState<ComputerApps[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let cancelled = false;
        setFailed(false);
        void fetch(URL)
            .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
            .then((body: { computers: ComputerApps[] }) => !cancelled && setComputers(body.computers))
            .catch(() => !cancelled && setFailed(true));
        return () => {
            cancelled = true;
        };
    }, [attempt]);

    const revoke = (computerId: string, key: string) => {
        const before = computers;
        setComputers(
            (current) =>
                current?.map((each) => (each.id === computerId ? { ...each, apps: each.apps?.filter((app) => app.key !== key) ?? null } : each)) ?? null
        );
        void fetch(URL, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ computerId, key }) })
            .then((response) => {
                if (!response.ok) throw new Error(String(response.status));
            })
            .catch(() => {
                setComputers(before);
                setFailed(true);
            });
    };

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <h2 className="text-sm font-medium text-foreground">{t("computer.settings.title")}</h2>
            <ComputerSettingsForm state={settings} />
            {failed ? (
                <p className="flex flex-wrap items-center gap-2 text-sm text-danger-ink">
                    {t("computer.apps.failed")}
                    <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt((count) => count + 1)}>
                        {t("computer.apps.retry")}
                    </Button>
                </p>
            ) : computers === null ? (
                <div className="h-16 animate-pulse rounded-lg bg-muted" aria-busy />
            ) : computers.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("computer.apps.noComputer")}</p>
            ) : (
                computers.map((computer) => (
                    <div key={computer.id} className="flex min-w-0 flex-col gap-1">
                        <h3 className="truncate text-sm font-medium text-foreground" title={computer.name}>
                            {computer.name}
                        </h3>
                        {computer.apps === null ? (
                            <p className="text-sm text-muted-foreground">{t("computer.apps.unreadable")}</p>
                        ) : computer.apps.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("computer.apps.none")}</p>
                        ) : (
                            <ul className="flex flex-col divide-y divide-border">
                                {computer.apps.map((app) => (
                                    <li key={app.key} className="flex min-w-0 items-center gap-2 py-1.5">
                                        <span className="min-w-0 flex-1 truncate text-sm text-foreground" title={app.name}>
                                            {app.name}
                                        </span>
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                            {t(`computer.apps.${app.answer}`)}
                                        </span>
                                        <Button type="button" size="sm" variant="ghost" onClick={() => revoke(computer.id, app.key)}>
                                            {t("computer.apps.remove")}
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                ))
            )}
        </div>
    );
}
