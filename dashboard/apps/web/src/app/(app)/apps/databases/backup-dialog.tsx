"use client";

/**
 * How one database is backed up: on which plan, when it last was, and the way
 * to its copies. Opened from the database's own menu, so keeping it safe does
 * not start by looking for it again in another app.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { HardDriveDownload, Loader2 } from "lucide-react";
import { RelativeTime } from "@/components/relative-time";
import type { DataConnectionView } from "@/lib/data/connections";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    databaseBackupsAction,
    scheduleDatabaseBackupsAction,
    type DatabaseBackups
} from "./data-actions";

/** The plan picker's value for "only when somebody asks". */
const BY_HAND = "";

export function BackupDialog({
    connection,
    onClose,
    onBackUp
}: {
    connection: DataConnectionView;
    onClose: () => void;
    /** Back it up now; the screen behind says how it is going. */
    onBackUp: () => void;
}) {
    const t = useTranslations("databases");
    const tc = useTranslations("common");
    const [backups, setBackups] = useState<DatabaseBackups | null>(null);
    const [planId, setPlanId] = useState(BY_HAND);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        let live = true;
        void databaseBackupsAction(connection.id).then((result) => {
            if (!live) return;
            if (!result.backups) return setError(result.error ?? "");
            setBackups(result.backups);
            setPlanId(result.backups.planId ?? BY_HAND);
        });
        return () => {
            live = false;
        };
    }, [connection.id]);

    const save = async () => {
        setSaving(true);
        setError("");
        const result = await scheduleDatabaseBackupsAction({
            id: connection.id,
            planId: planId || null
        });
        setSaving(false);
        if (result.error) setError(result.error);
        else onClose();
    };

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-w-md">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("backups.title", { name: connection.name })}</ui.DialogTitle>
                    <ui.DialogDescription>{t("backups.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex flex-col gap-4">
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("backups.when")}</span>
                        {backups || error ? (
                            <ui.Select
                                aria-label={t("backups.when")}
                                value={planId}
                                onValueChange={setPlanId}
                                disabled={!backups}
                                options={[
                                    { value: BY_HAND, label: t("backups.byHand") },
                                    ...(backups?.plans ?? []).map((plan) => ({
                                        value: plan.id,
                                        label: plan.name
                                    }))
                                ]}
                            />
                        ) : (
                            <ui.Skeleton className="h-9 w-full" />
                        )}
                        <span className="text-xs text-muted-foreground">
                            {backups?.plans.length === 0
                                ? t.rich("backups.noPlans", {
                                      a: (chunks) => (
                                          <Link
                                              key="plans"
                                              href="/apps/backups"
                                              className="text-primary hover:underline"
                                          >
                                              {chunks}
                                          </Link>
                                      )
                                  })
                                : t("backups.planHint")}
                        </span>
                    </label>

                    {backups && (
                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                            {backups.lastBackupAt ? (
                                <span>
                                    {t("backups.last")} <RelativeTime iso={backups.lastBackupAt} />
                                </span>
                            ) : (
                                t("backups.none")
                            )}
                            {backups.resourceId && (
                                <Link
                                    href={`/apps/backups/${backups.resourceId}`}
                                    className="text-primary hover:underline"
                                >
                                    {t("backups.copies")}
                                </Link>
                            )}
                        </p>
                    )}

                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}

                    <div className="flex flex-wrap justify-end gap-2">
                        <ui.Button
                            variant="ghost"
                            className="sm:me-auto"
                            disabled={!backups}
                            onClick={() => {
                                onBackUp();
                                onClose();
                            }}
                        >
                            <HardDriveDownload className="size-4" />
                            {t("backups.now")}
                        </ui.Button>
                        <ui.DialogClose asChild>
                            <ui.Button variant="ghost">{tc("actions.cancel")}</ui.Button>
                        </ui.DialogClose>
                        <ui.Button onClick={() => void save()} disabled={!backups || saving}>
                            {saving && <Loader2 className="size-4 animate-spin" />}
                            {tc("actions.save")}
                        </ui.Button>
                    </div>
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
