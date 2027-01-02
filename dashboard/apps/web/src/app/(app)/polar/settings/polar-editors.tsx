"use client";

/**
 * Polar in an editor: the block VS Code, Zed, a JetBrains IDE or any other
 * Agent Client Protocol client takes, generated for this instance's address
 * (`lib/polar/acp-setup.ts`), with a key made here and written into it.
 *
 * The block follows what the server will serve (`editorSetupAccessAction`):
 * nothing to paste for an account that may not use Polar, and no key to
 * create for one that cannot hold a key with the Polar permission.
 */

import Link from "next/link";
import { useAppUrl } from "@/components/app-url";
import { JsonView } from "@/components/json-view";
import { VsCodeExtensionTile } from "./polar-vscode-tile";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { createApiKeyAction } from "@/app/(app)/account/api-keys/actions";
import { Button, cn, CopyButton, SegmentedControl, settingType, Skeleton, useToast } from "@polaris/ui";
import {
    ACP_EDITORS,
    acpSnippet,
    VSCODE_ACP_EXTENSION,
    VSCODE_WAYS,
    vsCodeModelsSnippet,
    type AcpEditor,
    type VsCodeWay
} from "@/lib/polar/acp-setup";
import { editorSetupAccessAction } from "@/app/(app)/polar/settings/routing-actions";

type Access = { use: boolean; keys: boolean } | "failed" | null;

export function EditorsCard() {
    const t = useTranslations("polar");
    const toast = useToast();
    const base = useAppUrl().replace(/\/+$/, "");
    const [editor, setEditor] = useState<AcpEditor>("vscode");
    const [way, setWay] = useState<VsCodeWay>("models");
    const [secret, setSecret] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [access, setAccess] = useState<Access>(null);

    const check = useCallback(() => {
        setAccess(null);
        editorSetupAccessAction().then(setAccess, () => setAccess("failed"));
    }, []);
    useEffect(check, [check]);

    const createKey = async () => {
        setCreating(true);
        try {
            const created = await createApiKeyAction({ name: t("routing.editors.keyName"), scopes: ["polar.use"] });
            if (created.secret) setSecret(created.secret);
            else toast.show({ title: created.error ?? t("routing.editors.keyFailed") });
        } catch {
            toast.show({ title: t("routing.editors.keyFailed") });
        } finally {
            setCreating(false);
        }
    };

    // VS Code's chat asks for the key itself, so the block there carries none.
    const asksKey = editor === "vscode" && way === "models";

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("routing.editors.title")}</h3>
                <p className={settingType.hint}>{t("routing.editors.intro")}</p>
            </div>
            {access !== null && access !== "failed" && access.use ? <VsCodeExtensionTile /> : null}
            {access === null ? (
                <Skeleton className="h-48 w-full rounded-md" data-testid="editors-skeleton" />
            ) : access === "failed" ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2">
                    <p className={cn(settingType.hint, "min-w-0")}>{t("routing.editors.checkFailed")}</p>
                    <Button size="sm" variant="outline" onClick={check}>
                        {t("routing.editors.retry")}
                    </Button>
                </div>
            ) : !access.use ? (
                <p className={cn(settingType.small, "rounded-md border border-border px-3 py-2 text-muted-foreground")}>
                    {t("routing.editors.noAccess")}
                </p>
            ) : (
                <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-2">
                    <SegmentedControl
                        value={editor}
                        onValueChange={setEditor}
                        size="sm"
                        aria-label={t("routing.editors.pick")}
                        options={ACP_EDITORS.map((value) => ({ value, label: t(`routing.editors.${value}.name`) }))}
                    />
                    {editor === "vscode" ? (
                        <>
                            <SegmentedControl
                                value={way}
                                onValueChange={setWay}
                                size="sm"
                                aria-label={t("routing.editors.vscode.way")}
                                options={VSCODE_WAYS.map((value) => ({
                                    value,
                                    label: t(`routing.editors.vscode.ways.${value}`)
                                }))}
                            />
                            <p className={settingType.hint}>
                                {way === "models"
                                    ? t("routing.editors.vscode.whereModels")
                                    : t.rich("routing.editors.vscode.whereAgent", {
                                          link: (chunks) => (
                                              <a
                                                  key="link"
                                                  href={VSCODE_ACP_EXTENSION}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="text-primary hover:underline"
                                              >
                                                  {chunks}
                                              </a>
                                          )
                                      })}
                            </p>
                        </>
                    ) : (
                        <p className={settingType.hint}>{t(`routing.editors.${editor}.where`)}</p>
                    )}
                    <JsonView
                        value={
                            asksKey
                                ? vsCodeModelsSnippet(base)
                                : acpSnippet(editor, base, secret ?? undefined)
                        }
                        label={t(`routing.editors.${editor}.name`)}
                    />
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {!access.keys ? (
                            <p className={cn(settingType.hint, "min-w-0")}>{t("routing.editors.noKeys")}</p>
                        ) : secret && asksKey ? (
                            <>
                                <code className={cn(settingType.small, "min-w-0 break-all font-mono text-foreground")}>
                                    {secret}
                                </code>
                                <CopyButton value={secret} />
                                <p className={cn(settingType.hint, "min-w-0 basis-full")}>
                                    {t("routing.editors.keyOnce")}
                                </p>
                            </>
                        ) : secret ? (
                            <p className={cn(settingType.hint, "min-w-0")}>{t("routing.editors.keyMade")}</p>
                        ) : (
                            <>
                                <Button size="sm" variant="outline" onClick={createKey} disabled={creating}>
                                    {t("routing.editors.createKey")}
                                </Button>
                                <p className={cn(settingType.hint, "min-w-0")}>
                                    {t.rich("routing.editors.keyHint", {
                                        link: (chunks) => (
                                            <Link key="link" href="/account/api-keys" className="text-primary hover:underline">
                                                {chunks}
                                            </Link>
                                        )
                                    })}
                                </p>
                            </>
                        )}
                    </div>
                    {asksKey ? null : (
                        <p className={settingType.hint}>{t("routing.editors.node")}</p>
                    )}
                </div>
            )}
        </section>
    );
}
