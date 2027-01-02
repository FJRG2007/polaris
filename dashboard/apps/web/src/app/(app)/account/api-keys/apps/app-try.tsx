"use client";

/** One real request as the app, and which model answered it and why. */

import * as actions from "./app-actions";
import { useState, useTransition } from "react";
import type { AppTry } from "@/lib/polar/gateway/app-try";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { GatewayProfile } from "@/lib/polar/gateway/profiles";
import { Button, Select, Textarea, cn, settingType } from "@polaris/ui";
import type { AppConnectionChoice } from "@/lib/polar/gateway/app-rules";

const AUTO = "auto";

export function AppTrySection({
    profile,
    choices,
    readOnly,
    onDone
}: {
    profile: GatewayProfile;
    choices: AppConnectionChoice[] | null;
    readOnly: boolean;
    onDone: () => void;
}) {
    const t = useTranslations("account");
    const [model, setModel] = useState(AUTO);
    const [prompt, setPrompt] = useState("");
    const [answer, setAnswer] = useState<AppTry | null>(null);
    const [pending, startTransition] = useTransition();
    const ids = new Set<string>([AUTO, ...(profile.app?.aliases.map((alias) => alias.name) ?? [])]);
    for (const choice of choices ?? []) {
        const chosen = profile.app?.access === "chosen" ? profile.app.connections : null;
        const entry = chosen?.find((one) => (one.keyId ?? one.provider) === (choice.keyId ?? choice.provider));
        if (chosen && !entry) continue;
        for (const listed of choice.models) {
            if (entry?.models && !entry.models.includes(listed.id)) continue;
            ids.add(`${choice.provider}/${listed.id}`);
        }
    }
    const send = () =>
        startTransition(async () => {
            const result = await actions.tryAppRequest(profile.id, { model, prompt });
            setAnswer(result.ok ? result.value : { ok: false, error: result.error });
            onDone();
        });
    const strategy = profile.app?.strategy ?? "order";
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                <span className="font-medium">{t("apiKeys.polar.appPage.tryModel")}</span>
                <Select
                    value={model}
                    options={[...ids].slice(0, 500).map((id) => ({ value: id, label: id }))}
                    onValueChange={setModel}
                />
            </label>
            <Textarea
                aria-label={t("apiKeys.polar.appPage.tryPrompt")}
                placeholder={t("apiKeys.polar.appPage.tryPrompt")}
                value={prompt}
                maxLength={4000}
                rows={3}
                onChange={(event) => setPrompt(event.target.value)}
            />
            <Button
                type="button"
                variant="outline"
                className="w-fit"
                disabled={readOnly || pending || !prompt.trim()}
                onClick={send}
            >
                {pending ? t("apiKeys.polar.appPage.sending") : t("apiKeys.polar.appPage.send")}
            </Button>
            {answer && !answer.ok ? (
                <p role="alert" className={settingType.error}>
                    {answer.error}
                </p>
            ) : null}
            {answer?.ok ? (
                <div
                    role="status"
                    className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3"
                >
                    <p className={cn(settingType.body, "break-words font-medium")}>
                        {t("apiKeys.polar.appPage.answeredBy", {
                            model: answer.model,
                            provider: answer.provider
                        })}
                    </p>
                    <p className={cn(settingType.small, "break-words text-muted-foreground")}>
                        {answer.fallbacks > 0
                            ? t("apiKeys.polar.appPage.whyFallback", {
                                  count: answer.fallbacks,
                                  trail: answer.trail
                              })
                            : t("apiKeys.polar.appPage.whyFirst", {
                                  strategy: t(`apiKeys.polar.app.strategies.${strategy}`)
                              })}
                        {" · "}
                        {t("apiKeys.polar.appPage.spent", {
                            tokens: answer.tokens,
                            ms: answer.ms
                        })}
                    </p>
                    <p className={cn(settingType.body, "max-h-60 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words")}>
                        {answer.text}
                    </p>
                </div>
            ) : null}
        </div>
    );
}
