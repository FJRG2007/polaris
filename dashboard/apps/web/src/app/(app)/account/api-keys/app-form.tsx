"use client";

/**
 * An app's settings, on its page: name and picture, what it may use and in what
 * order, the names it gives models, its prompt and its limits.
 */

import * as actions from "./polar-actions";
import { AppRulesFields } from "./app-rules-fields";
import {
    APP_LOGO_MAX,
    appRulesSchema,
    withoutGone,
    type AppConnectionChoice,
    type AppRules
} from "@/lib/polar/gateway/app-rules";
import { useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { GatewayProfile } from "@/lib/polar/gateway/profiles";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { Button, Input, Select, Skeleton, Textarea, cn, settingType } from "@polaris/ui";

const NONE = "none";
const LOGO_SIDE = 128;

/** A whole number from a field, or null when it is empty. */
function countOf(text: string): number | null | "bad" {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const value = Number(trimmed);
    return Number.isInteger(value) && value > 0 ? value : "bad";
}

/** An amount as typed, with either decimal mark; empty is none. */
function moneyOf(typed: string): number | null | "bad" {
    const trimmed = typed.trim().replace(",", ".");
    if (!trimmed) return null;
    return /^\d{1,8}(\.\d{1,2})?$/.test(trimmed) && Number(trimmed) > 0 ? Number(trimmed) : "bad";
}

/** A picked picture cut square and small enough to keep on the app's row. */
async function logoOf(file: File): Promise<string | null> {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) return null;
    const canvas = document.createElement("canvas");
    canvas.width = LOGO_SIDE;
    canvas.height = LOGO_SIDE;
    const side = Math.min(bitmap.width, bitmap.height);
    canvas
        .getContext("2d")
        ?.drawImage(
            bitmap,
            (bitmap.width - side) / 2,
            (bitmap.height - side) / 2,
            side,
            side,
            0,
            0,
            LOGO_SIDE,
            LOGO_SIDE
        );
    const url = canvas.toDataURL("image/webp", 0.85);
    return url.length <= APP_LOGO_MAX ? url : null;
}

export function AppForm({
    profile,
    models,
    choices,
    readOnly,
    onSaved
}: {
    profile: GatewayProfile;
    models: string[];
    /** Null while they load. */
    choices: AppConnectionChoice[] | null;
    readOnly: boolean;
    onSaved: () => void;
}) {
    const t = useTranslations("account");
    const [choose, picker] = useChooseFiles();
    const [name, setName] = useState(profile.name);
    const [logo, setLogo] = useState(profile.logo ?? "");
    const [prompt, setPrompt] = useState(profile.systemPrompt);
    const [model, setModel] = useState(profile.model ?? NONE);
    const [tokens, setTokens] = useState(profile.monthlyTokens?.toString() ?? "");
    const [requests, setRequests] = useState(profile.monthlyRequests?.toString() ?? "");
    const [money, setMoney] = useState(profile.monthlyUsd?.toString() ?? "");
    const [edited, setRules] = useState<AppRules | null>(null);
    const stored = profile.app ?? appRulesSchema.parse({});
    // Until the person changes them, the stored rules without what is gone.
    const rules = edited ?? (choices ? withoutGone(stored, choices) : stored);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    const [pending, startTransition] = useTransition();
    const modelOptions = [
        { value: NONE, label: t("apiKeys.polar.profiles.anyModel") },
        ...[...new Set([...(profile.model ? [profile.model] : []), ...models])].map((id) => ({
            value: id,
            label: id
        }))
    ];
    const pickLogo = async () => {
        const [file] = await choose({ accept: "image/png,image/jpeg,image/webp" });
        if (!file) return;
        const url = await logoOf(file);
        if (!url) return setError(t("apiKeys.polar.appPage.logoBad"));
        setError(null);
        setLogo(url);
    };
    const submit = () => {
        setSaved(false);
        const monthlyTokens = countOf(tokens);
        const monthlyRequests = countOf(requests);
        if (monthlyTokens === "bad" || monthlyRequests === "bad")
            return setError(t("apiKeys.polar.errors.wholeNumber"));
        const monthlyUsd = moneyOf(money);
        if (monthlyUsd === "bad") return setError(t("apiKeys.polar.errors.amount"));
        setError(null);
        startTransition(async () => {
            const result = await actions.saveProfile(profile.id, {
                name,
                logo,
                systemPrompt: prompt,
                model: model === NONE ? null : model,
                monthlyTokens,
                monthlyRequests,
                monthlyUsd,
                // Untouched rules leave a plain app plain.
                app:
                    !profile.app &&
                    JSON.stringify(rules) === JSON.stringify(appRulesSchema.parse({}))
                        ? null
                        : rules
            });
            if (!result.ok) return setError(result.error);
            setSaved(true);
            onSaved();
        });
    };
    const field = cn(settingType.body, "flex min-w-0 flex-col gap-1.5");
    const limit = cn(field, "flex-1 basis-40");
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <label className={field}>
                <span className="font-medium">{t("apiKeys.polar.name")}</span>
                <Input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
            </label>
            <div className={field}>
                <span className="font-medium">{t("apiKeys.polar.appPage.logo")}</span>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {logo ? (
                        <img src={logo} alt="" className="size-10 rounded-md border border-border" />
                    ) : null}
                    <Button type="button" size="sm" variant="outline" onClick={() => void pickLogo()}>
                        {t("apiKeys.polar.appPage.logoPick")}
                    </Button>
                    {logo ? (
                        <Button type="button" size="sm" variant="ghost" onClick={() => setLogo("")}>
                            {t("apiKeys.polar.app.remove")}
                        </Button>
                    ) : null}
                </div>
            </div>
            <label className={field}>
                <span className="font-medium">{t("apiKeys.polar.profiles.prompt")}</span>
                <Textarea
                    value={prompt}
                    maxLength={20_000}
                    rows={4}
                    placeholder={t("apiKeys.polar.profiles.promptPlaceholder")}
                    onChange={(event) => setPrompt(event.target.value)}
                />
                <span className={settingType.hint}>{t("apiKeys.polar.profiles.promptHint")}</span>
            </label>
            <label className={field}>
                <span className="font-medium">{t("apiKeys.polar.profiles.model")}</span>
                <Select value={model} options={modelOptions} onValueChange={setModel} />
            </label>
            <div className="flex flex-wrap gap-3">
                <label className={limit}>
                    <span className="font-medium">{t("apiKeys.polar.profiles.monthlyTokens")}</span>
                    <Input
                        inputMode="numeric"
                        value={tokens}
                        placeholder={t("apiKeys.polar.profiles.noCap")}
                        onChange={(event) => setTokens(event.target.value)}
                    />
                </label>
                <label className={limit}>
                    <span className="font-medium">{t("apiKeys.polar.profiles.monthlyRequests")}</span>
                    <Input
                        inputMode="numeric"
                        value={requests}
                        placeholder={t("apiKeys.polar.profiles.noCap")}
                        onChange={(event) => setRequests(event.target.value)}
                    />
                </label>
                <label className={limit}>
                    <span className="font-medium">{t("apiKeys.polar.profiles.monthlyUsd")}</span>
                    <Input
                        inputMode="decimal"
                        value={money}
                        placeholder={t("apiKeys.polar.profiles.noCap")}
                        onChange={(event) => setMoney(event.target.value)}
                    />
                    <span className={settingType.hint}>
                        {t("apiKeys.polar.profiles.monthlyUsdHint")}
                    </span>
                </label>
            </div>
            {choices ? (
                <AppRulesFields rules={rules} choices={choices} onChange={setRules} />
            ) : (
                <Skeleton className="h-24 w-full" />
            )}
            {error ? <p className={settingType.error}>{error}</p> : null}
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    disabled={
                        readOnly ||
                        pending ||
                        !choices ||
                        !name.trim() ||
                        (rules.access === "chosen" && rules.connections.length === 0)
                    }
                    onClick={submit}
                >
                    {t("apiKeys.polar.save")}
                </Button>
                {saved ? (
                    <span role="status" className={settingType.hint}>
                        {t("apiKeys.polar.appPage.saved")}
                    </span>
                ) : null}
            </div>
            {picker}
        </div>
    );
}
