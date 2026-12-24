"use client";

/**
 * The developer API's own hostname: `api.example.com` or `api.polaris.example.com`,
 * whatever the owner chooses. Only the public API answers there, with API keys; the
 * dashboard's address keeps serving the same paths, so nothing built against it
 * breaks when a hostname is set or removed.
 *
 * The record it needs is shown with the values to type, and checked against the
 * public resolvers from here - on open, on demand, and every half minute while it is
 * not answering yet, so the card turns green on its own once the registrar's change
 * reaches the world. With a Cloudflare token connected, saving creates the record.
 */

import Link from "next/link";
import { siteAddressField } from "@/lib/domain-fields";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { PageSection } from "@/components/page-section";
import type { ApiHostStatus } from "@/lib/api-host-status";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { Button, cn, DnsRecordTable, Input, settingType, Skeleton } from "@polaris/ui";
import { apiHostStatusAction, saveApiDomainAction, type ApiHostRecord } from "./actions";

const CACHE_KEY = "admin.apiHostStatus";
/** A kept answer older than this is not painted: DNS may have changed since. */
const MAX_AGE_MS = 5 * 60_000;
/** How often the record is asked about again while it is not answering yet. */
const RECHECK_MS = 30_000;

export function ApiHostCard() {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const [status, setStatus] = useState<ApiHostStatus | null>(null);
    const [draft, setDraft] = useState("");
    const [touched, setTouched] = useState(false);
    const [saving, setSaving] = useState(false);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [record, setRecord] = useState<ApiHostRecord>(null);
    const live = useRef(true);

    const adopt = useCallback((next: ApiHostStatus) => {
        setStatus(next);
        writeSnapshot(CACHE_KEY, next);
    }, []);

    const check = useCallback(async () => {
        setChecking(true);
        try {
            const next = await apiHostStatusAction();
            if (!live.current) return;
            adopt(next);
            setError(null);
        } catch {
            if (live.current) setError(t("domains.api.readFailed"));
        } finally {
            if (live.current) setChecking(false);
        }
    }, [adopt, t]);

    useEffect(() => {
        live.current = true;
        const kept = readSnapshot<ApiHostStatus>(CACHE_KEY, MAX_AGE_MS);
        if (kept) setStatus(kept.value);
        void check();
        return () => {
            live.current = false;
        };
    }, [check]);

    // The field follows the stored name until somebody types in it.
    useEffect(() => {
        if (!touched) setDraft(status?.host ?? "");
    }, [status?.host, touched]);

    const pending = status?.host && status.state !== "done";
    useEffect(() => {
        if (!pending) return;
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") void check();
        }, RECHECK_MS);
        return () => window.clearInterval(timer);
    }, [pending, check]);

    const field = siteAddressField(draft);
    const stored = status?.host ?? "";
    // Compared as the bare name the server stores, so `https://` or a trailing
    // slash on the same name is not an edit.
    const value = field.value.toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
    const changed = value !== stored;

    async function save(host: string) {
        setSaving(true);
        setError(null);
        try {
            const result = await saveApiDomainAction({ host });
            if ("error" in result) {
                setError(result.error);
                return;
            }
            adopt(result.status);
            setRecord(result.record);
            setTouched(false);
            setDraft(result.status.host ?? "");
        } catch {
            setError(t("domains.api.saveFailed"));
        } finally {
            setSaving(false);
        }
    }

    return (
        <PageSection
            id="api-host"
            title={t("domains.api.title")}
            description={t("domains.api.description")}
        >
            {status === null ? (
                error ? null : <div className="flex flex-col gap-1">
                    <Skeleton className="h-3.5 w-28" />
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-3 w-4/5" />
                </div>
            ) : (
                <form
                    className="flex flex-col gap-1"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (field.ok && changed && !saving) void save(value);
                    }}
                >
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("domains.api.field")}
                        <div className="flex min-w-0 flex-wrap items-start gap-2">
                            <Input
                                value={draft}
                                onChange={(event) => {
                                    setTouched(true);
                                    setDraft(event.target.value);
                                }}
                                placeholder="api.example.com"
                                autoComplete="off"
                                spellCheck={false}
                                aria-invalid={!field.ok}
                                className="min-w-48 flex-1"
                            />
                            <Button
                                type="submit"
                                aria-disabled={!field.ok || !changed}
                                disabled={saving}
                                aria-busy={saving}
                            >
                                {saving ? tc("actions.saving") : tc("actions.save")}
                            </Button>
                            {stored ? (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    disabled={saving}
                                    onClick={() => void save("")}
                                >
                                    {t("domains.api.remove")}
                                </Button>
                            ) : null}
                        </div>
                    </label>
                    {!field.ok ? (
                        <span className={settingType.error}>{t("domains.own.invalidAddress")}</span>
                    ) : null}
                    <span className={settingType.hint}>{t("domains.api.hint")}</span>
                </form>
            )}

            {error ? (
                <p
                    role="alert"
                    className={cn(settingType.small, "flex items-start gap-2 rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-danger-ink")}
                >
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {error}
                </p>
            ) : null}
            {error && status === null ? (
                <Button size="sm" variant="secondary" className="w-fit" onClick={() => void check()} disabled={checking}>
                    <RefreshCw className="size-4 shrink-0" /> {t("domains.tryAgain")}
                </Button>
            ) : null}

            {status?.host ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={cn(settingType.body, "font-medium")}>
                            {t("domains.api.recordTitle")}
                        </span>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void check()}
                            disabled={checking}
                            aria-busy={checking}
                        >
                            <RefreshCw className={cn("size-4 shrink-0", checking && "animate-spin")} />
                            {t("domains.api.check")}
                        </Button>
                    </div>
                    <DnsRecordTable
                        records={[
                            {
                                type: "A",
                                name: status.host,
                                value: status.ip,
                                valueFallback: t("domains.api.noAddress"),
                                status:
                                    status.state === "done"
                                        ? "done"
                                        : status.state === "conflict"
                                          ? "conflict"
                                          : "waiting",
                                statusLabel:
                                    status.state === "propagating"
                                        ? t("domains.api.propagating")
                                        : undefined
                            }
                        ]}
                    />
                    <p className={settingType.hint} role="status">
                        {status.state === "done"
                            ? t("domains.api.done", { host: status.host })
                            : status.state === "conflict"
                              ? t("domains.api.conflict", { answers: status.answers.join(", ") })
                              : status.state === "propagating"
                                ? t("domains.api.propagatingHint", {
                                      minutes: Math.max(1, Math.ceil((status.waitSeconds ?? 0) / 60))
                                  })
                                : t("domains.api.waiting")}
                    </p>
                    {record === "created" ? (
                        <p className={cn(settingType.hint, "text-success")}>{t("domains.api.created")}</p>
                    ) : record === "conflict" ? (
                        <p className={settingType.hint}>{t("domains.api.notOverwritten")}</p>
                    ) : null}
                    <Link
                        href="/account/api-keys/reference"
                        className={cn(settingType.small, "w-fit text-primary underline-offset-2 hover:underline")}
                    >
                        {t("domains.api.reference")}
                    </Link>
                </div>
            ) : null}
        </PageSection>
    );
}
