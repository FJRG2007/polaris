"use client";

/** Each connected repository: where its CI runs, and whether its workflows
 *  follow that choice yet. */

import { Github } from "lucide-react";
import { useRouter } from "next/navigation";
import { AdoptDialog } from "./adopt-dialog";
import { setCiModeAction } from "./ci-actions";
import { useState, useTransition } from "react";
import type { NamespaceKey } from "@/lib/i18n/types";
import { CI_MODES, type CiMode } from "@polaris/core";
import { Badge, Card, CardBody, Select } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface RepoCiView {
    key: string;
    up: boolean;
    mode: CiMode;
    workflowModes: Record<string, CiMode>;
    /** The workflows that follow the choice, or null when GitHub would not say. */
    adopted: string[] | null;
    /** The variable cannot be read or written with the permissions held. */
    denied: boolean;
}

export function RepoCiList({ repos }: { repos: RepoCiView[] }) {
    return (
        <ul className="flex flex-col gap-2">
            {repos.map((repo) => (
                <li key={repo.key}>
                    <RepoCi repo={repo} />
                </li>
            ))}
        </ul>
    );
}

function RepoCi({ repo }: { repo: RepoCiView }) {
    const t = useTranslations("runners");
    const router = useRouter();
    const [, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);
    // Choices already made and not yet read back; dropped when the server refuses.
    const [chosen, setChosen] = useState<Record<string, string>>({});

    const modeName = (mode: CiMode) => t(`ci.modes.${mode}` as NamespaceKey<"runners">);
    const options = CI_MODES.map((mode) => ({ value: mode, label: modeName(mode) }));
    const mode = (chosen[""] as CiMode | undefined) ?? repo.mode;

    function choose(value: string, workflow?: string) {
        const slot = workflow ?? "";
        if (value === (workflow ? (repo.workflowModes[workflow] ?? "inherit") : repo.mode)) return;
        setError(null);
        setChosen((current) => ({ ...current, [slot]: value }));
        startTransition(async () => {
            const result = await setCiModeAction({
                repo: repo.key,
                mode: value === "inherit" ? null : value,
                workflow
            });
            if (result.error) {
                setError(result.error);
                setChosen((current) => {
                    const { [slot]: _refused, ...rest } = current;
                    return rest;
                });
                return;
            }
            router.refresh();
        });
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                        <Github className="size-4 shrink-0" aria-hidden />
                        <span className="truncate" title={repo.key}>
                            {repo.key}
                        </span>
                        <Badge variant={repo.up ? "primary" : "neutral"}>{repo.up ? t("ci.up") : t("ci.down")}</Badge>
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                        <Select
                            aria-label={t("ci.modeFor", { name: repo.key })}
                            className="w-56"
                            value={mode}
                            onValueChange={(value) => choose(value)}
                            disabled={repo.denied}
                            options={options}
                        />
                        <AdoptDialog repo={repo.key} />
                    </span>
                </div>
                <p className="text-xs text-muted-foreground">
                    {t(`ci.modeHints.${mode}` as NamespaceKey<"runners">)}
                </p>
                {repo.denied ? <p className="text-xs text-warning">{t("ci.needsVariables")}</p> : null}
                {repo.adopted === null ? (
                    <p className="text-xs text-muted-foreground">{t("ci.unreadable")}</p>
                ) : repo.adopted.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t("ci.notAdopted")}</p>
                ) : (
                    <ul className="flex flex-col gap-1">
                        {repo.adopted.map((file) => (
                            <li key={file} className="flex flex-wrap items-center justify-between gap-2">
                                <span className="min-w-0 break-all font-mono text-xs">{file}</span>
                                <Select
                                    aria-label={t("ci.modeFor", { name: file })}
                                    className="w-56"
                                    value={chosen[file] ?? repo.workflowModes[file] ?? "inherit"}
                                    onValueChange={(value) => choose(value, file)}
                                    disabled={repo.denied}
                                    options={[{ value: "inherit", label: t("ci.sameAsRepo") }, ...options]}
                                />
                            </li>
                        ))}
                    </ul>
                )}
                {error ? <p className="text-xs text-danger">{error}</p> : null}
            </CardBody>
        </Card>
    );
}
