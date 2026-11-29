"use client";

/**
 * Which sign-in check runs on the password, sign-up, reset and emailed-link
 * endpoints (docs/auth-captcha.md): the built-in proof of work, or a provider
 * whose keys the administrator brings. Keys are tested against the provider
 * before they are saved; a secret already kept is never sent back to the page.
 */

import { useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Feedback } from "@/app/(app)/account/security/setting-card";
import { saveCaptchaAction, testCaptchaAction } from "./captcha-actions";
import { Button, Card, CardBody, ChoiceCard, cn, Input, settingType } from "@polaris/ui";
import { CAPTCHA_PROVIDERS, captchaConfigInput, type CaptchaProvider } from "@/lib/captcha/shared";

export interface CaptchaView {
    readonly provider: CaptchaProvider;
    readonly siteKey: string | null;
    readonly projectId: string | null;
    readonly hasSecret: boolean;
}

export function CaptchaCard({ current }: { current: CaptchaView }) {
    const t = useTranslations("admin");
    const [saved, setSaved] = useState(current);
    const [provider, setProvider] = useState<CaptchaProvider>(current.provider);
    const [siteKey, setSiteKey] = useState(current.siteKey ?? "");
    const [projectId, setProjectId] = useState(current.projectId ?? "");
    const [secret, setSecret] = useState("");
    const [feedback, setFeedback] = useState<{ ok?: string; error?: string }>({});
    const [busy, setBusy] = useState<"test" | "save" | null>(null);
    const [, startTransition] = useTransition();

    // Spelled out so every key is visible to the catalog checks.
    const words: Record<CaptchaProvider, { title: string; summary: string }> = {
        pow: { title: t("security.captcha.providers.pow.title"), summary: t("security.captcha.providers.pow.summary") },
        hcaptcha: { title: t("security.captcha.providers.hcaptcha.title"), summary: t("security.captcha.providers.hcaptcha.summary") },
        "recaptcha-enterprise": {
            title: t("security.captcha.providers.recaptcha.title"),
            summary: t("security.captcha.providers.recaptcha.summary")
        },
        turnstile: { title: t("security.captcha.providers.turnstile.title"), summary: t("security.captcha.providers.turnstile.summary") }
    };
    const third = provider !== "pow";
    // A secret kept for another provider does not carry over to this one.
    const keepsSecret = saved.hasSecret && saved.provider === provider;
    const input = third
        ? {
              provider,
              siteKey,
              ...(provider === "recaptcha-enterprise" ? { projectId } : {}),
              ...(secret.trim() ? { secret } : {})
          }
        : { provider };
    const valid = captchaConfigInput.safeParse(input).success && (!third || keepsSecret || secret.trim() !== "");
    const dirty =
        provider !== saved.provider ||
        (third && (siteKey.trim() !== (saved.siteKey ?? "") || secret.trim() !== "")) ||
        (provider === "recaptcha-enterprise" && projectId.trim() !== (saved.projectId ?? ""));
    // A field only says it is wrong once something was typed into it.
    const fieldError = (value: string) =>
        value.trim() !== "" && !/^[A-Za-z0-9_\-.:]+$/.test(value.trim()) ? t("security.captcha.errors.keyCharacters") : null;

    const run = (kind: "test" | "save") => {
        setBusy(kind);
        setFeedback({});
        startTransition(async () => {
            const outcome = await (kind === "test" ? testCaptchaAction(input) : saveCaptchaAction(input)).catch(() => ({
                error: t("security.errors.saveFailed")
            }));
            setBusy(null);
            if ("error" in outcome) return setFeedback({ error: outcome.error });
            setFeedback({ ok: outcome.ok });
            if (kind === "save") {
                setSaved({
                    provider,
                    siteKey: third ? siteKey.trim() : null,
                    projectId: provider === "recaptcha-enterprise" ? projectId.trim() : null,
                    hasSecret: third
                });
                setSecret("");
            }
        });
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                    <h2 className="text-sm font-medium">{t("security.captcha.title")}</h2>
                    <p className={settingType.hint}>{t("security.captcha.hint")}</p>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label={t("security.captcha.title")}>
                    {CAPTCHA_PROVIDERS.map((value) => (
                        <ChoiceCard
                            key={value}
                            selected={provider === value}
                            onSelect={() => {
                                setProvider(value);
                                setFeedback({});
                            }}
                            title={words[value].title}
                            summary={words[value].summary}
                        />
                    ))}
                </div>
                {third ? (
                    <div className="flex flex-col gap-3">
                        <KeyField
                            label={t("security.captcha.siteKey")}
                            value={siteKey}
                            onChange={setSiteKey}
                            error={fieldError(siteKey)}
                        />
                        {provider === "recaptcha-enterprise" ? (
                            <KeyField
                                label={t("security.captcha.projectId")}
                                value={projectId}
                                onChange={setProjectId}
                                error={fieldError(projectId)}
                            />
                        ) : null}
                        <KeyField
                            label={t(provider === "recaptcha-enterprise" ? "security.captcha.apiKey" : "security.captcha.secret")}
                            value={secret}
                            onChange={setSecret}
                            error={fieldError(secret)}
                            secret
                            required={!keepsSecret}
                            placeholder={keepsSecret ? t("security.captcha.secretKept") : undefined}
                        />
                        <p className={settingType.hint}>{t("security.captcha.fallback")}</p>
                    </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                    {third ? (
                        <Button size="sm" variant="outline" disabled={!valid || busy !== null} onClick={() => run("test")}>
                            {busy === "test" ? t("security.captcha.testing") : t("security.captcha.test")}
                        </Button>
                    ) : null}
                    <Button size="sm" disabled={!valid || !dirty || busy !== null} onClick={() => run("save")}>
                        {busy === "save" ? t("security.captcha.saving") : t("security.captcha.save")}
                    </Button>
                </div>
                <Feedback error={feedback.error} ok={feedback.ok} />
            </CardBody>
        </Card>
    );
}

function KeyField({
    label,
    value,
    onChange,
    error,
    secret = false,
    required = true,
    placeholder
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    error: string | null;
    secret?: boolean;
    required?: boolean;
    placeholder?: string;
}) {
    return (
        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
            <span className={cn(settingType.hint, "font-medium")}>
                {label}
                {required ? " *" : ""}
            </span>
            <Input
                type={secret ? "password" : "text"}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                placeholder={placeholder}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                maxLength={512}
            />
            {error ? <span className={settingType.error}>{error}</span> : null}
        </label>
    );
}
