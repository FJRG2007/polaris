"use client";

/** Each connected repository: where its CI runs, and whether its workflows
 *  follow that choice yet. */

import { Github } from "lucide-react";
import { useRouter } from "next/navigation";
import { AdoptDialog } from "./adopt-dialog";
import { setCiModeAction, updatePickAction } from "./ci-actions";
import { useState, useTransition } from "react";
import type { NamespaceKey } from "@/lib/i18n/types";
import {
    CI_MODES,
    CI_PREFERENCES,
    ciModeFor,
    ciPreference,
    type CiMode,
    type CiPreference
} from "@polaris/core";
import { Badge, Button, Card, CardBody, Select } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface RepoCiView {
    key: string;
    up: boolean;
    /** GitHub's machines are not serving this repository's jobs. */
    trouble: boolean;
    mode: CiMode;
    workflowModes: Record<string, CiMode>;
    /** The workflows that follow the choice, or null when GitHub would not say. */
    adopted: string[] | null;
    /** The variable cannot be read or written with the permissions held. */
    denied: boolean;
    /** The repository carries an older copy of what Polaris writes. */
    outdated: boolean;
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
    const { prefer, fallback } = ciPreference(mode);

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
                    <AdoptDialog repo={repo.key} />
                </div>
                <div className="flex flex-wrap items-end gap-3">
                    <label className="flex min-w-0 flex-col gap-1 text-xs">
                        {t("ci.preferLabel")}
                        <Select
                            aria-label={t("ci.modeFor", { name: repo.key })}
                            className="w-56"
                            value={prefer}
                            onValueChange={(value) => choose(ciModeFor(value as CiPreference, true))}
                            disabled={repo.denied}
                            options={CI_PREFERENCES.map((value) => ({
                                value,
                                label: t(`ci.prefer.${value}` as NamespaceKey<"runners">)
                            }))}
                        />
                    </label>
                    {prefer === "github" ? (
                        <label className="flex min-w-0 flex-col gap-1 text-xs">
                            {t("ci.fallbackLabel")}
                            <Select
                                aria-label={t("ci.fallbackLabel")}
                                className="w-56"
                                value={fallback ? "use" : "wait"}
                                onValueChange={(value) => choose(ciModeFor("github", value === "use"))}
                                disabled={repo.denied}
                                options={[
                                    { value: "use", label: t("ci.fallback.use") },
                                    { value: "wait", label: t("ci.fallback.wait") }
                                ]}
                            />
                        </label>
                    ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                    {t(`ci.modeHints.${mode}` as NamespaceKey<"runners">)}
                </p>
                <p className="text-xs text-muted-foreground">{t("ci.limit")}</p>
                {repo.trouble ? <p className="text-xs text-warning">{t("ci.trouble")}</p> : null}
                {repo.denied ? <p className="text-xs text-warning">{t("ci.needsVariables")}</p> : null}
                {repo.outdated ? <UpdatePick repo={repo.key} /> : null}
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

/** An older copy in the repository is replaced only by a pull request, on a click. */
function UpdatePick({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const [sending, startSending] = useTransition();
    const [result, setResult] = useState<{ url?: string; error?: string }>({});

    return (
        <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-xs text-warning">{t("ci.outdated")}</p>
            {result.url ? (
                <Button asChild size="sm" variant="secondary">
                    <a href={result.url} target="_blank" rel="noreferrer noopener">
                        {t("ci.openPull")}
                    </a>
                </Button>
            ) : (
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={sending}
                    onClick={() => startSending(async () => setResult(await updatePickAction(repo)))}
                >
                    {sending ? t("ci.opening") : t("ci.createPull")}
                </Button>
            )}
            {result.error ? <p className="w-full text-xs text-danger">{result.error}</p> : null}
        </div>
    );
}
