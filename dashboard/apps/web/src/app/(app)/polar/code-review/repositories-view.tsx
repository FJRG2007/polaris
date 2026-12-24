"use client";

/**
 * The repositories connected, one button to connect another, and the weekly
 * security analysis. A repository's own settings are pages of its own.
 */

import Link from "next/link";
import { useState } from "react";
import { Plus } from "lucide-react";
import { AddRepository } from "./add-repository";
import { Button, settingType } from "@polaris/ui";
import { ConnectedRepos } from "./connected-repos";
import { repoPath } from "./repositories/[repoId]/sections";
import { SecurityCard, type SecurityRow } from "./security-card";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function RepositoriesView({
    canManage,
    securityRows = []
}: {
    canManage: boolean;
    securityRows?: SecurityRow[];
}) {
    const t = useTranslations("polar");
    const [adding, setAdding] = useState(false);
    const [added, setAdded] = useState<{ name: string; repoId: string | null } | null>(null);
    const [version, setVersion] = useState(0);
    return (
        <div className="flex min-w-0 flex-col gap-6">
            {canManage ? (
                <Button size="sm" className="self-end" onClick={() => setAdding(true)}>
                    <Plus className="size-4 shrink-0" aria-hidden />
                    {t("codeReview.add.button")}
                </Button>
            ) : (
                <p className={settingType.hint}>{t("codeReview.readOnly")}</p>
            )}
            {added ? (
                <p role="status" className={settingType.hint}>
                    {t("codeReview.add.added", { name: added.name })}{" "}
                    {added.repoId ? (
                        <Link href={repoPath(added.repoId)} className="text-primary underline">
                            {t("codeReview.add.open")}
                        </Link>
                    ) : null}
                </p>
            ) : null}
            <ConnectedRepos canManage={canManage} onAdd={() => setAdding(true)} version={version} />
            <AddRepository
                open={adding}
                onOpenChange={setAdding}
                onAdded={(name, repoId) => {
                    setAdded({ name, repoId });
                    setVersion((current) => current + 1);
                }}
            />
            <SecurityCard rows={securityRows} canManage={canManage} />
        </div>
    );
}
