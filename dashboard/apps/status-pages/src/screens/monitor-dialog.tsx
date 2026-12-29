"use client";

/**
 * Adding a monitor: first what to watch, then how. The defaults are enough, so
 * pasting an address and saving works; everything else sits under More options.
 */

import { useEffect, useState } from "react";
import { Field, FormDialog } from "./forms";
import { unwrap, useStatusT } from "./i18n";
import { checkInput } from "../model/schemas";
import { hostUi } from "@polaris/app-host/client";
import type { CheckView, DeployedTarget } from "../lib/manage";
import { deployedTargetsAction, saveCheckAction } from "../actions/manage";
import {
    Activity,
    AppWindow,
    CalendarClock,
    Globe,
    Plug,
    Server,
    ShieldCheck
} from "lucide-react";
import {
    DNS_TYPES,
    HTTP_METHODS,
    SAFE_METHODS,
    MAX_PUSH_INTERVAL_SEC,
    MIN_INTERVAL_SEC,
    MAX_INTERVAL_SEC,
    type CheckKind
} from "../model/checks";
import {
    SUBJECTS,
    SUBJECT_KIND,
    monitorPayload,
    monitorValues,
    type MonitorValues,
    type Subject
} from "./monitor-form";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Switch,
    Textarea
} from "@polaris/ui";

const { PagedPicker } = hostUi.pagedPicker;

const SUBJECT_ICON: Record<Subject, typeof Globe> = {
    website: Globe,
    app: AppWindow,
    server: Server,
    port: Plug,
    dns: Activity,
    certificate: ShieldCheck,
    job: CalendarClock
};

export interface MonitorTarget {
    /** The service it was opened from; empty for a new one. */
    readonly componentId: string;
    readonly check: CheckView | null;
}

export function MonitorDialog({
    pageId,
    services,
    manager,
    target,
    onClose,
    onSaved
}: {
    pageId: string;
    services: readonly { id: string; name: string }[];
    manager: boolean;
    target: MonitorTarget;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const { check } = target;
    const [subject, setSubject] = useState<Subject | null>(null);
    const [values, setValues] = useState(() => monitorValues(check, target.componentId));
    /** Whether Polaris has any deployed address to offer - a one-row read. */
    const [hasTargets, setHasTargets] = useState(false);
    useEffect(() => {
        if (!manager) return;
        let live = true;
        deployedTargetsAction({ limit: 1 })
            .then((answer) => {
                if (live && "items" in answer) setHasTargets(answer.items.length > 0);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [manager]);
    const set = (patch: Partial<MonitorValues>) =>
        setValues((current) => ({ ...current, ...patch }));
    const onOpenChange = (open: boolean) => {
        if (!open) onClose();
    };

    if (!check && !subject) {
        const offered = SUBJECTS.filter((one) => one !== "app" || hasTargets);
        return (
            <Dialog open onOpenChange={onOpenChange}>
                <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{t("monitor.newTitle")}</DialogTitle>
                    </DialogHeader>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {offered.map((one) => {
                            const Icon = SUBJECT_ICON[one];
                            return (
                                <button
                                    key={one}
                                    type="button"
                                    className="flex min-w-0 items-start gap-3 rounded-lg border border-border p-3 text-start hover:bg-card-hover"
                                    onClick={() => {
                                        setSubject(one);
                                        setValues(
                                            monitorValues(
                                                null,
                                                target.componentId,
                                                SUBJECT_KIND[one]
                                            )
                                        );
                                    }}
                                >
                                    <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                                    <span className="min-w-0">
                                        <span className="block text-sm font-medium">
                                            {t(`monitor.subject.${one}`)}
                                        </span>
                                        <span className="block text-xs text-muted-foreground">
                                            {t(`monitor.subject.${one}Hint`)}
                                        </span>
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </DialogContent>
            </Dialog>
        );
    }

    const kind = values.kind;
    const push = kind === "push";
    const id = check?.id ?? null;
    const payload = monitorPayload(pageId, id, values);
    const text = (
        key: keyof MonitorValues & string,
        label: string,
        options: {
            required?: boolean;
            error?: string | null;
            hint?: string;
            placeholder?: string;
            inputMode?: "numeric" | "decimal" | "url";
            max?: number;
        } = {}
    ) => (
        <Field
            label={label}
            required={options.required}
            error={options.error}
            hint={options.hint}
        >
            {(fieldId) => (
                <Input
                    id={fieldId}
                    value={values[key] as string}
                    maxLength={options.max ?? 200}
                    inputMode={options.inputMode}
                    placeholder={options.placeholder}
                    onChange={(event) => set({ [key]: event.target.value })}
                />
            )}
        </Field>
    );
    const choose = (
        label: string,
        value: string,
        options: { value: string; label: string }[],
        onValueChange: (value: string) => void
    ) => (
        <Field label={label}>
            {(fieldId) => (
                <Select
                    id={fieldId}
                    value={value}
                    onValueChange={onValueChange}
                    options={options}
                />
            )}
        </Field>
    );
    const toggle = (label: string, checked: boolean, onChange: (on: boolean) => void) => (
        <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-xs font-medium">{label}</p>
            <Switch checked={checked} aria-label={label} onChange={onChange} />
        </div>
    );
    const methods = manager ? HTTP_METHODS : HTTP_METHODS.filter((one) => SAFE_METHODS.includes(one));
    // A server is watched by ping or by one of its ports; both are offered.
    const serverMethod = !check && subject === "server";

    return (
        <FormDialog
            open
            onOpenChange={onOpenChange}
            title={check ? t("monitor.editTitle") : t(`monitor.subject.${subject!}`)}
            schema={checkInput}
            values={payload}
            blocked={push && !values.componentId && !values.componentName.trim()}
            submitLabel={check ? t("actions.save") : t("actions.add")}
            saved={check ? monitorPayload(pageId, id, monitorValues(check, target.componentId)) : undefined}
            onSubmit={async () => {
                await unwrap(() => saveCheckAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    {check ? null : (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setSubject(null)}
                        >
                            {t("monitor.change")}
                        </Button>
                    )}
                    {serverMethod
                        ? choose(
                              t("monitor.method"),
                              kind,
                              [
                                  { value: "icmp", label: t("monitor.methodPing") },
                                  { value: "tcp", label: t("monitor.methodPort") }
                              ],
                              (next) => set({ kind: next as CheckKind })
                          )
                        : null}
                    {kind === "http" && hasTargets && (subject === "app" || check) ? (
                        <Field label={t("check.deployed")} hint={t("check.deployedHint")}>
                            {(fieldId) => (
                                <PagedPicker<DeployedTarget>
                                    id={fieldId}
                                    read={deployedTargetsAction}
                                    scope={{}}
                                    cache="status:deployed-targets"
                                    value={null}
                                    onValueChange={(url) => set({ target: url })}
                                    placeholder={t("check.deployedPlaceholder")}
                                    searchPlaceholder={t("check.deployedSearch")}
                                    emptyText={t("check.deployedEmpty")}
                                />
                            )}
                        </Field>
                    ) : null}
                    {push ? (
                        <p className="text-xs text-muted-foreground">
                            {check ? t("detail.pushHint") : t("monitor.pushAfterSave")}
                        </p>
                    ) : (
                        text("target", kind === "http" ? t("check.url") : t("check.host"), {
                            required: true,
                            error: errors.target,
                            hint:
                                kind === "http"
                                    ? t("check.urlHint")
                                    : kind === "icmp"
                                      ? t("check.icmpHint")
                                      : t("check.hostHint"),
                            placeholder:
                                kind === "http" ? "https://example.com/health" : "example.com",
                            inputMode: "url",
                            max: 2048
                        })
                    )}
                    {kind === "tcp" || kind === "ping" || kind === "tls"
                        ? text("port", t("check.port"), {
                              required: kind === "tcp",
                              error: errors.port,
                              hint: kind === "ping" ? t("check.pingHint") : undefined,
                              placeholder: kind === "tcp" ? undefined : "443",
                              inputMode: "numeric",
                              max: 5
                          })
                        : null}
                    {kind === "dns" ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {choose(
                                t("check.dnsType"),
                                values.dnsType,
                                DNS_TYPES.map((type) => ({ value: type, label: type })),
                                (dnsType) => set({ dnsType })
                            )}
                            {text("dnsExpect", t("check.dnsExpect"), {
                                error: errors.dnsExpect,
                                hint: t("check.dnsExpectHint"),
                                max: 255
                            })}
                        </div>
                    ) : null}
                    {push ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {text("intervalSec", t("monitor.beatEvery"), {
                                required: true,
                                error: errors.intervalSec,
                                hint: t("monitor.beatEveryHint"),
                                inputMode: "numeric",
                                max: MAX_PUSH_INTERVAL_SEC.toString().length
                            })}
                            {text("graceSec", t("monitor.grace"), {
                                error: errors.graceSec,
                                hint: t("monitor.graceHint"),
                                inputMode: "numeric",
                                max: 5
                            })}
                        </div>
                    ) : null}
                    <Field label={t("monitor.service")}>
                        {(fieldId) => (
                            <Select
                                id={fieldId}
                                value={values.componentId || "new"}
                                onValueChange={(next) =>
                                    set({ componentId: next === "new" ? "" : next })
                                }
                                options={[
                                    { value: "new", label: t("monitor.newService") },
                                    ...services.map((one) => ({ value: one.id, label: one.name }))
                                ]}
                            />
                        )}
                    </Field>
                    {values.componentId
                        ? null
                        : text("componentName", t("monitor.serviceName"), {
                              required: push,
                              hint: push
                                  ? t("monitor.serviceNameRequired")
                                  : t("monitor.serviceNameHint"),
                              max: 80
                          })}
                    <details className="space-y-3">
                        <summary className="cursor-pointer text-xs font-medium">
                            {t("monitor.advanced")}
                        </summary>
                        {kind === "http" ? (
                            <>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    {text("expectStatus", t("check.expectStatus"), {
                                        error: errors.expectStatus,
                                        hint: t("check.expectStatusHint"),
                                        inputMode: "numeric",
                                        max: 3
                                    })}
                                    {choose(
                                        t("monitor.requestMethod"),
                                        values.method,
                                        methods.map((one) => ({ value: one, label: one })),
                                        (method) => set({ method })
                                    )}
                                    {text("keyword", t("check.keyword"), {
                                        error: errors.keyword,
                                        hint: t("check.keywordHint")
                                    })}
                                    {choose(
                                        t("monitor.keywordMode"),
                                        values.keywordAbsent ? "absent" : "present",
                                        [
                                            { value: "present", label: t("monitor.keywordPresent") },
                                            { value: "absent", label: t("monitor.keywordAbsent") }
                                        ],
                                        (mode) => set({ keywordAbsent: mode === "absent" })
                                    )}
                                    {text("jsonPath", t("monitor.jsonPath"), {
                                        error: errors.jsonPath,
                                        hint: t("monitor.jsonPathHint")
                                    })}
                                    {text("jsonExpect", t("monitor.jsonExpect"), {
                                        error: errors.jsonExpect,
                                        hint: t("monitor.jsonExpectHint")
                                    })}
                                </div>
                                {toggle(t("monitor.follow"), values.followRedirects, (on) =>
                                    set({ followRedirects: on })
                                )}
                                {manager ? (
                                    <Field
                                        label={t("monitor.headers")}
                                        error={errors.headers ? t("errors.headers") : null}
                                        hint={t("monitor.headersHint")}
                                    >
                                        {(fieldId) => (
                                            <Textarea
                                                id={fieldId}
                                                rows={2}
                                                maxLength={4000}
                                                value={values.headers}
                                                onChange={(event) =>
                                                    set({ headers: event.target.value })
                                                }
                                            />
                                        )}
                                    </Field>
                                ) : null}
                                {manager && !SAFE_METHODS.includes(values.method) ? (
                                    <Field label={t("monitor.body")}>
                                        {(fieldId) => (
                                            <Textarea
                                                id={fieldId}
                                                rows={3}
                                                maxLength={8000}
                                                value={values.requestBody}
                                                onChange={(event) =>
                                                    set({ requestBody: event.target.value })
                                                }
                                            />
                                        )}
                                    </Field>
                                ) : null}
                            </>
                        ) : null}
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {kind === "http" || kind === "tls"
                                ? text("certWarnDays", t("monitor.certWarn"), {
                                      error: errors.certWarnDays,
                                      hint: t("monitor.certWarnHint"),
                                      inputMode: "numeric",
                                      max: 2
                                  })
                                : null}
                            {kind === "http" || kind === "tcp" || kind === "icmp" || kind === "ping"
                                ? text("maxLatencyMs", t("monitor.maxLatency"), {
                                      error: errors.maxLatencyMs,
                                      hint: t("monitor.maxLatencyHint"),
                                      inputMode: "numeric",
                                      max: 5
                                  })
                                : null}
                            {push ? null : (
                                <>
                                    {text("intervalSec", t("check.interval"), {
                                        required: true,
                                        error: errors.intervalSec,
                                        hint: t("check.intervalHint", {
                                            min: MIN_INTERVAL_SEC.toString(),
                                            max: MAX_INTERVAL_SEC.toString()
                                        }),
                                        inputMode: "numeric",
                                        max: 4
                                    })}
                                    {text("timeoutSec", t("check.timeout"), {
                                        required: true,
                                        error: errors.timeoutMs,
                                        hint: t("check.timeoutHint"),
                                        inputMode: "decimal",
                                        max: 4
                                    })}
                                </>
                            )}
                            {text("failAfter", t("monitor.failAfter"), {
                                required: true,
                                error: errors.failAfter,
                                hint: t("monitor.failAfterHint"),
                                inputMode: "numeric",
                                max: 2
                            })}
                        </div>
                        {toggle(t("check.enabled"), values.enabled, (enabled) => set({ enabled }))}
                    </details>
                </>
            )}
        </FormDialog>
    );
}
