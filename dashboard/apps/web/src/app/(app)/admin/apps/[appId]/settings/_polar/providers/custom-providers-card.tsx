"use client";

/**
 * The deployment's own AI providers: any OpenAI- or Anthropic-compatible
 * endpoint an administrator adds, offered beside the catalog's in every key
 * picker.
 *
 * The form is checked on every keystroke against the schema the server parses
 * (`custom-provider-schema.ts`), so a field the server would refuse is marked
 * while it is typed. Adding and removing both show at once and are put back if
 * the server refuses; a refused add reopens the form with what was typed.
 */

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { IntegrationLogo } from "@/components/logos";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { CustomProviderView } from "@/lib/integrations/provider-catalog";
import {
    EMPTY_PROVIDER_FORM,
    normalizeProviderUrl,
    slugifyProviderName,
    type CustomProviderForm
} from "@/lib/integrations/custom-provider-schema";
import { CustomProviderDialog } from "@/components/model-keys/custom-provider-dialog";
import { Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import { addCustomProviderAction, removeCustomProviderAction } from "./actions";

type Form = CustomProviderForm;

type ErrorCode = "taken" | "envTaken" | "invalid" | "failed";

export function CustomProvidersCard({ initial }: { initial: CustomProviderView[] }) {
    const t = useTranslations("polar");
    const [confirm, confirmElement] = useConfirm();
    const [rows, setRows] = useState(initial);
    const [served, setServed] = useState(initial);
    if (served !== initial) {
        setServed(initial);
        setRows(initial);
    }
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState<Form>(EMPTY_PROVIDER_FORM);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const words = (code: string) => t(`admin.providers.custom.errors.${code as ErrorCode}`);

    const add = (values: Form) => {
        const slug = values.slug.trim().toLowerCase() || slugifyProviderName(values.name);
        const optimistic: CustomProviderView = {
            slug,
            name: values.name.trim(),
            baseUrl: normalizeProviderUrl(values.baseUrl),
            wire: values.wire === "anthropic" ? "anthropic" : "openai",
            envVar: values.envVar.trim().toUpperCase(),
            defaultModel: values.defaultModel.trim(),
            keys: 0,
            keyless: values.keyless === "yes"
        };
        const previous = rows;
        setRows([...rows, optimistic]);
        setOpen(false);
        setRefusal(null);
        setError(null);
        void (async () => {
            const result = await runAction(() => addCustomProviderAction(values), setError);
            if (result?.ok) {
                setRows((now) => now.map((row) => (row.slug === slug ? result.provider : row)));
                setForm(EMPTY_PROVIDER_FORM);
                return;
            }
            // Put it back, and the form with it, saying why.
            setRows(previous);
            if (result) {
                setRefusal(words(result.reason));
                setOpen(true);
            }
        })();
    };

    const remove = async (row: CustomProviderView) => {
        const ok = await confirm({
            title: t("admin.providers.custom.removeTitle", { name: row.name }),
            description:
                row.keys > 0
                    ? t("admin.providers.custom.removeKeys", { count: row.keys })
                    : t("admin.providers.custom.removeBody"),
            confirmLabel: t("admin.providers.custom.remove"),
            danger: true
        });
        if (!ok) return;
        const previous = rows;
        setRows(rows.filter((one) => one.slug !== row.slug));
        setError(null);
        const result = await runAction(
            () => removeCustomProviderAction({ slug: row.slug }),
            setError
        );
        if (!result?.ok) {
            setRows(previous);
            if (result) setError(words(result.reason));
        }
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex min-w-0 items-start gap-3">
                    <div className="min-w-0 flex-1">
                        <h2 className="text-sm font-medium">{t("admin.providers.custom.title")}</h2>
                        <p className={settingType.hint}>{t("admin.providers.custom.hint")}</p>
                    </div>
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                            setRefusal(null);
                            setOpen(true);
                        }}
                    >
                        <Plus className="size-4 shrink-0" />
                        {t("admin.providers.custom.add")}
                    </Button>
                </div>
                {rows.length === 0 ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("admin.providers.custom.empty")}
                    </p>
                ) : (
                    <ul className="divide-border flex flex-col divide-y">
                        {rows.map((row) => (
                            <li key={row.slug} className="flex min-w-0 items-center gap-3 py-2">
                                <IntegrationLogo
                                    slug={row.slug}
                                    name={row.name}
                                    className="size-4 shrink-0"
                                />
                                <div className="min-w-0 flex-1">
                                    <p
                                        className={cn(settingType.body, "truncate")}
                                        title={row.name}
                                    >
                                        {row.name}
                                    </p>
                                    <p
                                        className={cn(settingType.hint, "truncate")}
                                        title={row.baseUrl}
                                    >
                                        {row.baseUrl} -{" "}
                                        {row.keyless ? t("admin.providers.custom.noKey") : row.envVar}
                                        {row.keys > 0
                                            ? ` - ${t("admin.providers.custom.keys", { count: row.keys })}`
                                            : ""}
                                    </p>
                                </div>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("admin.providers.custom.removeTitle", {
                                        name: row.name
                                    })}
                                    title={t("admin.providers.custom.remove")}
                                    onClick={() => void remove(row)}
                                >
                                    <Trash2 className="size-4 shrink-0" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                {error ? <p className={settingType.error}>{error}</p> : null}
            </CardBody>
            {open ? (
                <CustomProviderDialog
                    form={form}
                    onChange={setForm}
                    refusal={refusal}
                    startOnForm={refusal !== null}
                    taken={new Set(rows.map((row) => row.slug))}
                    onClose={() => setOpen(false)}
                    onSave={add}
                />
            ) : null}
            {confirmElement}
        </Card>
    );
}
