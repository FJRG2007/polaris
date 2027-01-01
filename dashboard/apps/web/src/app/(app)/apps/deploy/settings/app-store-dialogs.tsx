"use client";

/** Beside what a project's apps keep: one value written out, and how to use the
 *  store from code. */

import { useEffect, useState } from "react";
import { storeCode } from "./app-store-code";
import * as actions from "../app-store-actions";
import { Loader2, RefreshCw } from "lucide-react";
import { CodeView } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    cn,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    SegmentedControl,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

const CODE = "max-h-80 overflow-auto overscroll-contain";

export function StoredValueDialog({
    projectId,
    environmentId,
    name,
    onClose
}: {
    projectId: string;
    environmentId: string;
    name: string | null;
    onClose: () => void;
}) {
    const t = useTranslations("deploySettings");
    const [value, setValue] = useState<{ text: string; cut: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(name !== null, () => {
        setValue(null);
        setError(null);
    });
    useEffect(() => {
        if (name === null) return;
        let current = true;
        void actions
            .storedValueAction({ projectId, environmentId, name })
            .catch(() => ({ error: t("appStore.failed"), value: undefined }))
            .then((result) => {
                if (!current) return;
                if (result.value) setValue(result.value);
                else setError(result.error ?? t("appStore.failed"));
            });
        return () => {
            current = false;
        };
    }, [name, projectId, environmentId, t]);
    return (
        <Dialog open={name !== null} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-2xl" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle className="break-all">{name}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    {error && <p className={settingType.error}>{error}</p>}
                    {value ? (
                        <CodeView
                            value={value.text}
                            language="json"
                            label={name ?? ""}
                            className={CODE}
                        />
                    ) : (
                        !error && <div className="h-32 animate-pulse rounded-md bg-muted" />
                    )}
                    {value?.cut && <p className={settingType.hint}>{t("appStore.cut")}</p>}
                </div>
            </DialogContent>
        </Dialog>
    );
}

type Language = "node" | "python" | "shell";
/** Names of the languages, which are not translated. */
const LANGUAGES: { value: Language; label: string }[] = [
    { value: "node", label: "Node.js" },
    { value: "python", label: "Python" },
    { value: "shell", label: "curl" }
];
const GRAMMAR: Record<Language, string> = { node: "javascript", python: "python", shell: "bash" };

export function AppStoreConnectDialog({
    projectId,
    environmentId,
    open,
    onClose
}: {
    projectId: string;
    environmentId: string;
    open: boolean;
    onClose: () => void;
}) {
    const t = useTranslations("deploySettings");
    const [language, setLanguage] = useState<Language>("node");
    const [connection, setConnection] = useState<actions.StoreConnection | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [renewing, setRenewing] = useState<"no" | "asking" | "saving" | "done">("no");
    useResetOnOpen(open, () => {
        setLanguage("node");
        setConnection(null);
        setError(null);
        setRenewing("no");
    });
    useEffect(() => {
        if (!open) return;
        let current = true;
        void actions
            .storeConnectionAction({ projectId, environmentId })
            .catch(() => ({ error: t("appStore.failed"), connection: undefined }))
            .then((result) => {
                if (!current) return;
                if (result.connection) setConnection(result.connection);
                else setError(result.error ?? t("appStore.failed"));
            });
        return () => {
            current = false;
        };
    }, [open, projectId, environmentId, t]);

    async function renew() {
        if (renewing === "saving") return;
        setRenewing("saving");
        setError(null);
        const result = await actions
            .renewStoreKeyAction({ projectId, environmentId })
            .catch(() => ({ error: t("appStore.failed"), connection: undefined }));
        if (!result.connection) {
            setRenewing("asking");
            return setError(result.error ?? t("appStore.failed"));
        }
        setConnection(result.connection);
        setRenewing("done");
    }

    const field = (name: string, value: string) => (
        <div className="flex min-w-0 flex-col gap-1.5">
            <span className={cn(settingType.hint, "font-medium")}>{name}</span>
            <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 px-3 py-2">
                <code
                    className={cn(settingType.small, "min-w-0 flex-1 truncate font-mono")}
                    title={value}
                >
                    {value}
                </code>
                <CopyButton value={value} label={name} />
            </div>
        </div>
    );
    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("appStore.connectTitle")}</DialogTitle>
                    <DialogDescription>{t("appStore.connectHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    {error && <p className={settingType.error}>{error}</p>}
                    {connection ? (
                        <>
                            <div className="flex">
                                <SegmentedControl
                                    size="sm"
                                    value={language}
                                    onValueChange={setLanguage}
                                    options={LANGUAGES}
                                    aria-label={t("appStore.language")}
                                />
                            </div>
                            <CodeView
                                value={storeCode(language)}
                                language={GRAMMAR[language]}
                                label={t("appStore.code")}
                                className={CODE}
                            />
                            {field(t("appStore.address"), connection.address)}
                            {field(t("appStore.key"), connection.key)}
                            <p className={settingType.hint}>{t("appStore.keyHint")}</p>
                            {renewing === "done" ? (
                                <p className={settingType.hint}>{t("appStore.renewed")}</p>
                            ) : renewing === "no" ? (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="w-fit"
                                    onClick={() => setRenewing("asking")}
                                >
                                    <RefreshCw className="size-4" /> {t("appStore.renew")}
                                </Button>
                            ) : (
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 p-3">
                                    <p className={cn(settingType.hint, "min-w-0 flex-[1_1_16rem]")}>
                                        {t("appStore.renewWarning")}
                                    </p>
                                    <div className="flex flex-wrap gap-2">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => setRenewing("no")}
                                        >
                                            {t("appStore.cancel")}
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            disabled={renewing === "saving"}
                                            onClick={() => void renew()}
                                        >
                                            {renewing === "saving" && (
                                                <Loader2 className="size-4 animate-spin" />
                                            )}
                                            {t("appStore.renew")}
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </>
                    ) : (
                        !error && <div className="h-48 animate-pulse rounded-md bg-muted" />
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
