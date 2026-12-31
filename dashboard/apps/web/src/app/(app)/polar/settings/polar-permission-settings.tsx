"use client";

/**
 * How much Polar does without asking: the permission mode (the composer's
 * chip, here with its explanation), the kinds of step always allowed, and the
 * sites trusted or blocked, each added or removed here. Every change shows at
 * once and goes back, with a sentence, if the server refuses it.
 */

import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Checkbox,
    cn,
    Input,
    SegmentedControl,
    settingType,
    Skeleton
} from "@polaris/ui";
import * as perm from "@/lib/polar/permission-mode";
import { findListed } from "@/lib/list-entry";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AlreadyListed, LISTED_ROW_FOCUS, listedRowId } from "@/components/already-listed";

interface Rule {
    id: string;
    pattern: string;
    effect: perm.StoredEffect;
}

const ROW_SCOPE = "polar-site";

/** The rule `typed` repeats, compared as the stored pattern. */
function listedRule(rules: readonly Rule[], typed: string): Rule | null {
    return findListed(
        rules,
        typed,
        (rule) => rule.pattern,
        (value) => perm.normalizeDomainPattern(value) ?? ""
    );
}

interface View {
    mode: perm.PermissionMode;
    cap: perm.PermissionMode;
    categories: perm.AutoCategory[];
    rules: Rule[];
    /** Modes in which Polar may not sign in with the vault. */
    signInOff?: perm.PermissionMode[];
}

export function PolarPermissionSettings({ readOnly = false }: { readOnly?: boolean }) {
    const t = useTranslations("polar");
    const [view, setView] = useState<View | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [draft, setDraft] = useState("");
    const [draftError, setDraftError] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let live = true;
        fetch("/api/polar/permissions")
            .then((response) => (response.ok ? (response.json() as Promise<View>) : null))
            .catch(() => null)
            .then((found) => {
                if (!live) return;
                if (found) setView(found);
                else setLoadFailed(true);
            });
        return () => {
            live = false;
        };
    }, [attempt]);

    async function patch(change: Partial<Pick<View, "mode" | "categories" | "signInOff">>) {
        if (!view) return;
        const before = view;
        setFailed(null);
        setView({ ...view, ...change });
        const response = await fetch("/api/polar/permissions", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(change)
        }).catch(() => null);
        if (response?.ok) {
            setView((await response.json()) as View);
            return;
        }
        setView(before);
        setFailed(t("permissionMode.saveFailed"));
    }

    async function addRule(effect: perm.DomainEffect) {
        if (!view) return;
        const pattern = perm.normalizeDomainPattern(draft);
        if (!pattern) {
            setDraftError(t("permissionMode.siteInvalid"));
            return;
        }
        if (listedRule(view.rules, pattern)) return;
        setDraftError(null);
        const response = await fetch("/api/polar/permissions/domains", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pattern, effect })
        }).catch(() => null);
        if (!response?.ok) {
            setDraftError(
                response?.status === 409
                    ? t("permissionMode.siteLimit")
                    : t("permissionMode.saveFailed")
            );
            return;
        }
        const saved = (await response.json()) as Rule;
        setDraft("");
        setView((now) =>
            now
                ? {
                      ...now,
                      rules: [saved, ...now.rules.filter((rule) => rule.pattern !== saved.pattern)]
                  }
                : now
        );
    }

    async function removeRule(rule: Rule) {
        if (!view) return;
        const before = view;
        setFailed(null);
        setView({ ...view, rules: view.rules.filter((entry) => entry.id !== rule.id) });
        const response = await fetch(`/api/polar/permissions/domains/${rule.id}`, {
            method: "DELETE"
        }).catch(() => null);
        if (response?.ok || response?.status === 404) return;
        setView(before);
        setFailed(t("permissionMode.saveFailed"));
    }

    const trust = view ? perm.trustAllowed(view.cap) : true;
    const listed = view ? listedRule(view.rules, draft) : null;

    const siteName = (pattern: string) =>
        pattern.startsWith("*.")
            ? t("permissionMode.withSubdomains", { site: pattern.slice(2) })
            : pattern;

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                {failed ? (
                    <p role="alert" className={settingType.error}>
                        {failed}
                    </p>
                ) : null}
                {!view && loadFailed ? (
                    <div className="flex flex-wrap items-center gap-3">
                        <p
                            role="alert"
                            className={cn(settingType.error, "min-w-0 flex-[1_1_16rem]")}
                        >
                            {t("permissionMode.loadFailed")}
                        </p>
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                setLoadFailed(false);
                                setAttempt((count) => count + 1);
                            }}
                        >
                            {t("permissionMode.retry")}
                        </Button>
                    </div>
                ) : !view ? (
                    <Skeleton className="h-24 w-full" />
                ) : (
                    <>
                        <div className="flex flex-col gap-2">
                            <p className={cn(settingType.body, "font-medium")}>
                                {t("permissionMode.label")}
                            </p>
                            <SegmentedControl<perm.PermissionMode>
                                size="sm"
                                value={view.mode}
                                options={perm.PERMISSION_MODES.map((mode) => ({
                                    value: mode,
                                    label: t(`permissionMode.modes.${mode}`),
                                    disabled: readOnly || !perm.modeAllowed(mode, view.cap)
                                }))}
                                aria-label={t("permissionMode.label")}
                                onValueChange={(mode) => void patch({ mode })}
                            />
                            <p
                                className={cn(
                                    settingType.hint,
                                    view.mode === "bypass" && "text-warning-ink"
                                )}
                            >
                                {view.mode === "bypass"
                                    ? t("permissionMode.bypassBody")
                                    : t(`permissionMode.hints.${view.mode}`)}
                            </p>
                            {view.cap !== "bypass" ? (
                                <p className={settingType.hint}>
                                    {t("permissionMode.capped", {
                                        mode: t(`permissionMode.modes.${view.cap}`)
                                    })}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex flex-col gap-2">
                            <div className="min-w-0">
                                <p className={cn(settingType.body, "font-medium")}>
                                    {t("permissionMode.categoriesTitle")}
                                </p>
                                <p className={settingType.hint}>
                                    {trust
                                        ? t("permissionMode.categoriesHint")
                                        : t("permissionMode.trustCapped")}
                                </p>
                            </div>
                            <ul className="grid gap-2 sm:grid-cols-2">
                                {perm.AUTO_CATEGORIES.map((category) => {
                                    const on = view.categories.includes(category);
                                    return (
                                        <li key={category} className="min-w-0">
                                            <label
                                                className={cn(
                                                    settingType.body,
                                                    "flex min-w-0 items-center gap-2"
                                                )}
                                            >
                                                <Checkbox
                                                    checked={on && trust}
                                                    disabled={readOnly || !trust}
                                                    onChange={(event) =>
                                                        void patch({
                                                            categories: event.target.checked
                                                                ? [...view.categories, category]
                                                                : view.categories.filter(
                                                                      (entry) => entry !== category
                                                                  )
                                                        })
                                                    }
                                                />
                                                <span className="min-w-0 break-words">
                                                    {t(`permissionMode.categories.${category}`)}
                                                </span>
                                            </label>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                        <div className="flex flex-col gap-2">
                            <div className="min-w-0">
                                <p className={cn(settingType.body, "font-medium")}>
                                    {t("permissionMode.signInTitle")}
                                </p>
                                <p className={settingType.hint}>{t("permissionMode.signInHint")}</p>
                            </div>
                            <ul className="flex flex-wrap gap-x-6 gap-y-2">
                                {perm.PERMISSION_MODES.map((mode) => {
                                    const off = view.signInOff ?? [];
                                    return (
                                        <li key={mode} className="min-w-0">
                                            <label
                                                className={cn(
                                                    settingType.body,
                                                    "flex min-w-0 items-center gap-2"
                                                )}
                                            >
                                                <Checkbox
                                                    checked={!off.includes(mode)}
                                                    disabled={readOnly}
                                                    onChange={(event) =>
                                                        void patch({
                                                            signInOff: event.target.checked
                                                                ? off.filter(
                                                                      (entry) => entry !== mode
                                                                  )
                                                                : [...off, mode]
                                                        })
                                                    }
                                                />
                                                <span className="min-w-0 break-words">
                                                    {t(`permissionMode.modes.${mode}`)}
                                                </span>
                                            </label>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                        <div className="flex flex-col gap-2">
                            <div className="min-w-0">
                                <p className={cn(settingType.body, "font-medium")}>
                                    {t("permissionMode.sitesTitle")}
                                </p>
                                <p className={settingType.hint}>{t("permissionMode.sitesHint")}</p>
                                {trust ? null : (
                                    <p className={settingType.hint}>
                                        {t("permissionMode.trustCapped")}
                                    </p>
                                )}
                            </div>
                            {readOnly ? null : (
                                <div className="flex flex-wrap items-start gap-2">
                                    <div className="min-w-0 flex-[1_1_14rem]">
                                        <Input
                                            value={draft}
                                            placeholder={t("permissionMode.sitePlaceholder")}
                                            aria-label={t("permissionMode.sitesTitle")}
                                            aria-invalid={draftError || listed ? true : undefined}
                                            onChange={(event) => {
                                                setDraft(event.target.value);
                                                if (draftError) setDraftError(null);
                                            }}
                                            onKeyDown={(event) => {
                                                if (event.key === "Enter" && trust && !listed)
                                                    void addRule("allow");
                                            }}
                                        />
                                    </div>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={!draft.trim() || !trust || listed !== null}
                                        onClick={() => void addRule("allow")}
                                    >
                                        {t("permissionMode.siteAllow")}
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={!draft.trim() || listed !== null}
                                        onClick={() => void addRule("deny")}
                                    >
                                        {t("permissionMode.siteDeny")}
                                    </Button>
                                </div>
                            )}
                            {listed ? (
                                <AlreadyListed
                                    name={siteName(listed.pattern)}
                                    onShow={() => {
                                        const row = document.getElementById(
                                            listedRowId(ROW_SCOPE, listed.id)
                                        );
                                        row?.scrollIntoView?.({ block: "nearest" });
                                        row?.focus();
                                    }}
                                />
                            ) : draftError ? (
                                <p role="alert" className={settingType.error}>
                                    {draftError}
                                </p>
                            ) : null}
                            {view.rules.length === 0 ? (
                                <p className={cn(settingType.body, "text-muted-foreground")}>
                                    {t("permissionMode.sitesEmpty")}
                                </p>
                            ) : (
                                <ul className="flex flex-col divide-y divide-border">
                                    {view.rules.map((rule) => (
                                        <li
                                            key={rule.id}
                                            id={listedRowId(ROW_SCOPE, rule.id)}
                                            tabIndex={-1}
                                            className={cn(
                                                "flex flex-wrap items-center gap-3 py-2",
                                                LISTED_ROW_FOCUS
                                            )}
                                        >
                                            <p
                                                className={cn(
                                                    settingType.body,
                                                    "min-w-0 flex-[1_1_16rem] truncate font-medium"
                                                )}
                                                title={siteName(rule.pattern)}
                                            >
                                                {siteName(rule.pattern)}
                                            </p>
                                            <Badge
                                                variant={
                                                    rule.effect === "deny" ? "danger" : "neutral"
                                                }
                                            >
                                                {rule.effect === "deny"
                                                    ? t("permissionMode.blocked")
                                                    : rule.effect === "read"
                                                      ? t("permissionMode.trustedRead")
                                                      : t("permissionMode.trusted")}
                                            </Badge>
                                            {readOnly ? null : (
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    aria-label={t("permissionMode.removeLabel", {
                                                        site: siteName(rule.pattern)
                                                    })}
                                                    onClick={() => void removeRule(rule)}
                                                >
                                                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                                    {t("permissionMode.remove")}
                                                </Button>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </>
                )}
            </CardBody>
        </Card>
    );
}
