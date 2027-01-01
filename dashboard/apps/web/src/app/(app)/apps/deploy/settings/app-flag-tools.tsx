"use client";

/**
 * Beside the list of feature flags: how an app reads them, and what somebody in
 * particular would get.
 */

import { settingsCode } from "./app-flag-code";
import { useEffect, useState, useTransition } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { CodeSurface } from "@/components/code-surface";
import type { FlagAnswer } from "@/lib/deploy/app-flag-evaluate";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import {
    appFlagConnectionAction,
    renewAppFlagKeysAction,
    tryAppFlagsAction,
    type FlagConnection
} from "../app-flag-actions";
import {
    Button,
    cn,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Select,
    settingType,
    Textarea,
    useResetOnOpen
} from "@polaris/ui";

const label = cn(settingType.hint, "font-medium");

function EnvironmentPicker({
    settings,
    value,
    onChange
}: {
    settings: ProjectSettingsView;
    value: string;
    onChange: (id: string) => void;
}) {
    const t = useTranslations("deploySettings");
    if (settings.environments.length < 2) return null;
    return (
        <div className="flex flex-col gap-1.5">
            <span className={label}>{t("appFlags.environment")}</span>
            <Select
                value={value}
                onValueChange={onChange}
                options={settings.environments.map((one) => ({ value: one.id, label: one.name }))}
                aria-label={t("appFlags.environment")}
            />
        </div>
    );
}

type Language = "node" | "python" | "browser";
/** Names of the languages, which are not translated. */
const LANGUAGES: { value: Language; name: string }[] = [
    { value: "node", name: "Node.js" },
    { value: "python", name: "Python" }
];

export function AppFlagConnectDialog({
    settings,
    environmentId,
    open,
    onClose
}: {
    settings: ProjectSettingsView;
    environmentId: string | null;
    open: boolean;
    onClose: () => void;
}) {
    const t = useTranslations("deploySettings");
    const [environment, setEnvironment] = useState("");
    const [language, setLanguage] = useState<Language>("node");
    const [connection, setConnection] = useState<FlagConnection | null>(null);
    const [renewing, setRenewing] = useState(false);
    const [renewed, setRenewed] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const projectId = settings.id;
    useResetOnOpen(open, () => {
        setEnvironment(environmentId ?? settings.environments[0]?.id ?? "");
        setLanguage("node");
        setConnection(null);
        setError(null);
        setRenewing(false);
        setRenewed(false);
    });
    useEffect(() => {
        if (!open || !environment) return;
        let current = true;
        void appFlagConnectionAction({ projectId, environmentId: environment })
            .catch(() => ({ error: t("appFlags.failed"), connection: undefined }))
            .then((result) => {
                if (!current) return;
                if (result.connection) setConnection(result.connection);
                else setError(result.error ?? t("appFlags.failed"));
            });
        return () => {
            current = false;
        };
    }, [open, environment, projectId, t]);

    function pick(id: string) {
        if (id === environment) return;
        setEnvironment(id);
        setConnection(null);
        setError(null);
        setRenewing(false);
        setRenewed(false);
    }

    async function renew() {
        if (pending) return;
        setPending(true);
        setError(null);
        const result = await renewAppFlagKeysAction({
            projectId,
            environmentId: environment
        }).catch(() => ({ error: t("appFlags.failed"), connection: undefined }));
        setPending(false);
        if (!result.connection) return setError(result.error ?? t("appFlags.failed"));
        setConnection(result.connection);
        setRenewed(true);
    }

    const key = language === "browser" ? connection?.clientKey : connection?.serverKey;
    const code = connection && settingsCode(language, connection);
    const field = (name: string, value: string) => (
        <div className="flex min-w-0 flex-col gap-1.5">
            <span className={label}>{name}</span>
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
                    <DialogTitle>{t("appFlags.connectTitle")}</DialogTitle>
                    <DialogDescription>{t("appFlags.connectHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <EnvironmentPicker settings={settings} value={environment} onChange={pick} />
                    <SegmentedControl
                        size="sm"
                        value={language}
                        onValueChange={setLanguage}
                        options={[
                            ...LANGUAGES.map((one) => ({ value: one.value, label: one.name })),
                            { value: "browser" as const, label: t("appFlags.browser") }
                        ]}
                        aria-label={t("appFlags.language")}
                    />
                    <p className={settingType.hint}>
                        {language === "browser"
                            ? t("appFlags.browserHint")
                            : t("appFlags.serverHint")}
                    </p>
                    {error && <p className={settingType.error}>{error}</p>}
                    {connection && code && key ? (
                        <>
                            {field(t("appFlags.address"), connection.endpoint)}
                            {field(t("appFlags.apiKey"), key)}
                            <div className="relative min-w-0 overflow-hidden rounded-md border border-border/60">
                                <CodeSurface
                                    code={code}
                                    language={language === "python" ? "python" : "javascript"}
                                    ariaLabel={t("appFlags.code")}
                                    className="max-h-80 overflow-auto overscroll-contain"
                                />
                                <div className="absolute end-2 top-2">
                                    <CopyButton value={code} label={t("appFlags.code")} />
                                </div>
                            </div>
                            <p className={settingType.hint}>{t("appFlags.unreachable")}</p>
                            {renewed ? (
                                <p className={settingType.hint}>{t("appFlags.renewed")}</p>
                            ) : renewing ? (
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 p-3">
                                    <p className={cn(settingType.hint, "min-w-0 flex-[1_1_16rem]")}>
                                        {t("appFlags.renewWarning")}
                                    </p>
                                    <div className="flex flex-wrap gap-2">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => setRenewing(false)}
                                        >
                                            {t("appFlags.cancel")}
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            disabled={pending}
                                            onClick={() => void renew()}
                                        >
                                            {pending && <Loader2 className="size-4 animate-spin" />}
                                            {t("appFlags.renew")}
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="w-fit"
                                    onClick={() => setRenewing(true)}
                                >
                                    <RefreshCw className="size-4" /> {t("appFlags.renew")}
                                </Button>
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

/** `name=value` lines as what an app would send: numbers and yes or no as such. */
export function contextOf(targetingKey: string, lines: string): Record<string, unknown> {
    const context: [string, unknown][] = lines.split("\n").flatMap((line): [string, unknown][] => {
        const at = line.indexOf("=");
        const name = line.slice(0, at).trim();
        if (at < 1 || !name) return [];
        const value = line.slice(at + 1).trim();
        if (value === "true" || value === "false") return [[name, value === "true"]];
        return [[name, value !== "" && Number.isFinite(Number(value)) ? Number(value) : value]];
    });
    if (targetingKey.trim()) context.push(["targetingKey", targetingKey.trim()]);
    return Object.fromEntries(context);
}

export function AppFlagTryDialog({
    settings,
    environmentId,
    open,
    onClose
}: {
    settings: ProjectSettingsView;
    environmentId: string | null;
    open: boolean;
    onClose: () => void;
}) {
    const t = useTranslations("deploySettings");
    const [environment, setEnvironment] = useState("");
    const [who, setWho] = useState("");
    const [lines, setLines] = useState("");
    const [answers, setAnswers] = useState<{ key: string; answer: FlagAnswer }[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    useResetOnOpen(open, () => {
        setEnvironment(environmentId ?? settings.environments[0]?.id ?? "");
        setWho("");
        setLines("");
        setAnswers(null);
        setError(null);
    });

    function ask() {
        if (pending || !environment) return;
        setError(null);
        startTransition(async () => {
            const result = await tryAppFlagsAction({
                projectId: settings.id,
                environmentId: environment,
                context: contextOf(who, lines)
            }).catch(() => ({ error: t("appFlags.failed"), answers: undefined }));
            if (result.answers) setAnswers(result.answers);
            else setError(result.error ?? t("appFlags.failed"));
        });
    }

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("appFlags.tryTitle")}</DialogTitle>
                    <DialogDescription>{t("appFlags.tryHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        ask();
                    }}
                >
                    <EnvironmentPicker
                        settings={settings}
                        value={environment}
                        onChange={(id) => {
                            setEnvironment(id);
                            setAnswers(null);
                        }}
                    />
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{t("appFlags.who")}</span>
                        <Input
                            value={who}
                            spellCheck={false}
                            autoCapitalize="none"
                            placeholder="user-123"
                            onChange={(event) => setWho(event.target.value)}
                        />
                    </label>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{t("appFlags.attributes")}</span>
                        <Textarea
                            rows={3}
                            className={cn(settingType.body, "font-mono")}
                            value={lines}
                            spellCheck={false}
                            autoCapitalize="none"
                            placeholder={"plan=pro\ncountry=ES"}
                            onChange={(event) => setLines(event.target.value)}
                        />
                    </label>
                    {error && <p className={settingType.error}>{error}</p>}
                    {answers && (
                        <ul className="overflow-hidden rounded-md border border-border/60">
                            {answers.map(({ key, answer }) => (
                                <li
                                    key={key}
                                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-border/40 px-3 py-2 last:border-0"
                                >
                                    <code
                                        className={cn(
                                            settingType.small,
                                            "min-w-0 max-w-full truncate font-mono"
                                        )}
                                    >
                                        {key}
                                    </code>
                                    {"error" in answer ? (
                                        <span className={settingType.hint}>
                                            {t("appFlags.reasons.TARGETING_KEY_MISSING")}
                                        </span>
                                    ) : (
                                        <span className={cn(settingType.hint, "min-w-0 break-all")}>
                                            <code className="font-mono text-foreground">
                                                {JSON.stringify(answer.value)}
                                            </code>{" "}
                                            · {t(`appFlags.reasons.${answer.reason}`)}
                                        </span>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="flex justify-end">
                        <Button type="submit" disabled={pending || !environment}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {t("appFlags.tryIt")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
