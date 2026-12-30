"use client";

/**
 * Adding a monitor: first what to watch, then how. The defaults are enough, so
 * pasting an address and saving works; everything else sits under More options.
 */

import { REMOTE_KINDS } from "@/lib/monitors/locations";
import { LocationField } from "./location-field";
import { ResourceField } from "./resource-field";
import { isInternal } from "@/lib/monitors/kinds";
import { UrlTest } from "./url-test";
import { useEffect, useState } from "react";
import { PagedPicker } from "@/components/paged-picker";
import { checkInput } from "@/lib/monitors/schemas";
import { MonitorForm, Field } from "./monitor-fields";
import type { MonitorView } from "@/lib/monitors/views";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { DeployedTarget } from "@/lib/monitors/service";
import { monitorTargetsAction, saveMonitorAction } from "./actions";
import {
    Activity,
    AppWindow,
    CalendarClock,
    Globe,
    Plug,
    Server,
    ShieldCheck,
    Network,
    Gauge,
    Gamepad2,
    Database,
    Box,
    Layers
} from "lucide-react";
import {
    DNS_TYPES,
    HTTP_METHODS,
    SAFE_METHODS,
    MAX_PUSH_INTERVAL_SEC,
    MIN_INTERVAL_SEC,
    MAX_INTERVAL_SEC,
    type CheckKind
} from "@/lib/monitors/checks";
import {
    SUBJECTS,
    SUBJECT_KIND,
    monitorPayload,
    monitorValues,
    type MonitorValues,
    type Subject
} from "@/lib/monitors/form";
import {
    Button,
    DateInput,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Switch,
    Textarea
} from "@polaris/ui";

const SUBJECT_ICON: Record<Subject, typeof Globe> = {
    website: Globe,
    app: AppWindow,
    server: Server,
    port: Plug,
    dns: Activity,
    certificate: ShieldCheck,
    job: CalendarClock,
    grpc: Network,
    metrics: Gauge,
    game: Gamepad2,
    database: Database,
    container: Box,
    group: Layers
};

export function MonitorDialog({
    manager,
    monitor: check,
    componentId = "",
    onClose,
    onSaved
}: {
    manager: boolean;
    /** The monitor being edited, or null for a new one. */
    monitor: MonitorView | null;
    /** The status page service a new monitor is shown on. */
    componentId?: string;
    onClose: () => void;
    onSaved: (id: string) => void;
}) {
    const t = useTranslations("watch");
    const [subject, setSubject] = useState<Subject | null>(null);
    const [values, setValues] = useState(() => monitorValues(check, componentId));
    /** Whether Polaris has any deployed address to offer - a one-row read. */
    const [hasTargets, setHasTargets] = useState(false);
    useEffect(() => {
        if (!manager) return;
        let live = true;
        monitorTargetsAction({ limit: 1 })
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
        // What watches Polaris's own things is offered to whoever runs monitors.
        const offered = SUBJECTS.filter(
            (one) =>
                (one !== "app" || hasTargets) && (manager || !isInternal(SUBJECT_KIND[one]))
        );
        return (
            <Dialog open onOpenChange={onOpenChange}>
                <DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{t("monitors.monitor.newTitle")}</DialogTitle>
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
                                                componentId,
                                                SUBJECT_KIND[one]
                                            )
                                        );
                                    }}
                                >
                                    <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                                    <span className="min-w-0">
                                        <span className="block text-sm font-medium">
                                            {t(`monitors.monitor.subject.${one}`)}
                                        </span>
                                        <span className="block text-xs text-muted-foreground">
                                            {t(`monitors.monitor.subject.${one}Hint`)}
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
    const payload = monitorPayload(id, values);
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
        <MonitorForm
            onClose={onClose}
            title={check ? t("monitors.monitor.editTitle") : t(`monitors.monitor.subject.${subject!}`)}
            schema={checkInput}
            values={payload}
            submitLabel={check ? t("monitors.actions.save") : t("monitors.actions.add")}
            saved={check ? monitorPayload(id, monitorValues(check, componentId)) : undefined}
            onSubmit={async () => {
                const answer = await saveMonitorAction(payload);
                if ("error" in answer) throw new Error(answer.error);
                onSaved(answer.id);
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
                            {t("monitors.monitor.change")}
                        </Button>
                    )}
                    {serverMethod
                        ? choose(
                              t("monitors.monitor.method"),
                              kind,
                              [
                                  { value: "icmp", label: t("monitors.monitor.methodPing") },
                                  { value: "tcp", label: t("monitors.monitor.methodPort") }
                              ],
                              (next) => set({ kind: next as CheckKind })
                          )
                        : null}
                    {kind === "http" && hasTargets && (subject === "app" || check) ? (
                        <Field label={t("monitors.check.deployed")} hint={t("monitors.check.deployedHint")}>
                            {(fieldId) => (
                                <PagedPicker<DeployedTarget>
                                    id={fieldId}
                                    read={monitorTargetsAction}
                                    scope={{}}
                                    cache="watch:deployed-targets"
                                    value={null}
                                    onValueChange={(url) => set({ target: url })}
                                    placeholder={t("monitors.check.deployedPlaceholder")}
                                    searchPlaceholder={t("monitors.check.deployedSearch")}
                                    emptyText={t("monitors.check.deployedEmpty")}
                                />
                            )}
                        </Field>
                    ) : null}
                    {push ? (
                        <p className="text-xs text-muted-foreground">
                            {check ? t("monitors.detail.pushHint") : t("monitors.monitor.pushAfterSave")}
                        </p>
                    ) : kind === "group" || kind === "database" || kind === "container" ? (
                        <Field
                            label={t(`monitors.check.watched.${kind}`)}
                            required
                            error={errors.target}
                        >
                            {(fieldId) => (
                                <ResourceField
                                    id={fieldId}
                                    kind={kind}
                                    value={values.target}
                                    onChange={(target) => set({ target })}
                                />
                            )}
                        </Field>
                    ) : (
                        text("target", kind === "http" ? t("monitors.check.url") : t("monitors.check.host"), {
                            required: true,
                            error: errors.target,
                            hint:
                                kind === "http"
                                    ? t("monitors.check.urlHint")
                                    : kind === "icmp"
                                      ? t("monitors.check.icmpHint")
                                      : t("monitors.check.hostHint"),
                            placeholder:
                                kind === "http"
                                    ? "https://example.com/health"
                                    : kind === "prometheus"
                                      ? "https://example.com/metrics"
                                      : "example.com",
                            inputMode: "url",
                            max: 2048
                        })
                    )}
                    {kind === "tcp" || kind === "ping" || kind === "tls"
                        ? text("port", t("monitors.check.port"), {
                              required: kind === "tcp",
                              error: errors.port,
                              hint: kind === "ping" ? t("monitors.check.pingHint") : undefined,
                              placeholder: kind === "tcp" ? undefined : "443",
                              inputMode: "numeric",
                              max: 5
                          })
                        : null}
                    {kind === "grpc" || kind === "game" ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {text("port", t("monitors.check.port"), {
                                error: errors.port,
                                placeholder: kind === "grpc" ? "443" : "25565",
                                inputMode: "numeric",
                                max: 5
                            })}
                            {choose(
                                t(`monitors.check.variant.${kind}`),
                                values.variant,
                                (kind === "grpc"
                                    ? (["tls", "plain"] as const)
                                    : (["java", "bedrock", "steam"] as const)
                                ).map((one) => ({
                                    value: one,
                                    label: t(`monitors.check.variants.${one}`)
                                })),
                                (variant) => set({ variant })
                            )}
                            {kind === "grpc"
                                ? text("keyword", t("monitors.check.service"), {
                                      hint: t("monitors.check.serviceHint"),
                                      max: 120
                                  })
                                : null}
                        </div>
                    ) : null}
                    {kind === "prometheus" ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {text("jsonPath", t("monitors.check.metric"), {
                                required: true,
                                error: errors.jsonPath,
                                placeholder: 'up{job="api"}'
                            })}
                            {text("jsonExpect", t("monitors.check.rule"), {
                                required: true,
                                error: errors.jsonExpect,
                                placeholder: "== 1",
                                max: 40
                            })}
                        </div>
                    ) : null}
                    {kind === "group"
                        ? choose(
                              t("monitors.check.variant.group"),
                              values.variant,
                              (["all", "any"] as const).map((one) => ({
                                  value: one,
                                  label: t(`monitors.check.variants.${one}`)
                              })),
                              (variant) => set({ variant })
                          )
                        : null}
                    {kind === "dns" ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {choose(
                                t("monitors.check.dnsType"),
                                values.dnsType,
                                DNS_TYPES.map((type) => ({ value: type, label: type })),
                                (dnsType) => set({ dnsType })
                            )}
                            {text("dnsExpect", t("monitors.check.dnsExpect"), {
                                error: errors.dnsExpect,
                                hint: t("monitors.check.dnsExpectHint"),
                                max: 255
                            })}
                        </div>
                    ) : null}
                    {push ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {text("intervalSec", t("monitors.monitor.beatEvery"), {
                                required: true,
                                error: errors.intervalSec,
                                hint: t("monitors.monitor.beatEveryHint"),
                                inputMode: "numeric",
                                max: MAX_PUSH_INTERVAL_SEC.toString().length
                            })}
                            {text("graceSec", t("monitors.monitor.grace"), {
                                error: errors.graceSec,
                                hint: t("monitors.monitor.graceHint"),
                                inputMode: "numeric",
                                max: 5
                            })}
                        </div>
                    ) : null}
                    {push || kind === "group" || kind === "database" || kind === "container" ? null : (
                        <UrlTest payload={payload} />
                    )}
                    {manager && REMOTE_KINDS.includes(kind) ? (
                        <LocationField
                            value={values.locations}
                            onChange={(locations) => set({ locations })}
                            error={errors.locations}
                        />
                    ) : null}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {text("name", t("monitors.form.name"), { hint: t("monitors.form.nameHint"), max: 80 })}
                        {text("tags", t("monitors.form.tags"), {
                            error: errors.tags,
                            hint: t("monitors.form.tagsHint"),
                            max: 260
                        })}
                    </div>
                    <details className="space-y-3">
                        <summary className="cursor-pointer text-xs font-medium">
                            {t("monitors.monitor.advanced")}
                        </summary>
                        {kind === "http" ? (
                            <>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    {text("expectStatus", t("monitors.check.expectStatus"), {
                                        error: errors.expectStatus,
                                        hint: t("monitors.check.expectStatusHint"),
                                        inputMode: "numeric",
                                        max: 3
                                    })}
                                    {choose(
                                        t("monitors.monitor.requestMethod"),
                                        values.method,
                                        methods.map((one) => ({ value: one, label: one })),
                                        (method) => set({ method })
                                    )}
                                    {text("keyword", t("monitors.check.keyword"), {
                                        error: errors.keyword,
                                        hint: t("monitors.check.keywordHint")
                                    })}
                                    {choose(
                                        t("monitors.monitor.keywordMode"),
                                        values.keywordAbsent ? "absent" : "present",
                                        [
                                            { value: "present", label: t("monitors.monitor.keywordPresent") },
                                            { value: "absent", label: t("monitors.monitor.keywordAbsent") }
                                        ],
                                        (mode) => set({ keywordAbsent: mode === "absent" })
                                    )}
                                    {text("jsonPath", t("monitors.monitor.jsonPath"), {
                                        error: errors.jsonPath,
                                        hint: t("monitors.monitor.jsonPathHint")
                                    })}
                                    {text("jsonExpect", t("monitors.monitor.jsonExpect"), {
                                        error: errors.jsonExpect,
                                        hint: t("monitors.monitor.jsonExpectHint")
                                    })}
                                    {text("expectHeader", t("monitors.monitor.expectHeader"), {
                                        error: errors.expectHeader,
                                        hint: t("monitors.monitor.expectHeaderHint")
                                    })}
                                </div>
                                {toggle(t("monitors.monitor.follow"), values.followRedirects, (on) =>
                                    set({ followRedirects: on })
                                )}
                                {manager ? (
                                    <Field
                                        label={t("monitors.monitor.headers")}
                                        error={errors.headers ? t("monitors.errors.headers") : null}
                                        hint={t("monitors.monitor.headersHint")}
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
                                    <Field label={t("monitors.monitor.body")}>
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
                                ? text("certWarnDays", t("monitors.monitor.certWarn"), {
                                      error: errors.certWarnDays,
                                      hint: t("monitors.monitor.certWarnHint"),
                                      inputMode: "numeric",
                                      max: 2
                                  })
                                : null}
                            {kind === "http" || kind === "tcp" || kind === "icmp" || kind === "ping"
                                ? text("maxLatencyMs", t("monitors.monitor.maxLatency"), {
                                      error: errors.maxLatencyMs,
                                      hint: t("monitors.monitor.maxLatencyHint"),
                                      inputMode: "numeric",
                                      max: 5
                                  })
                                : null}
                            {push ? null : (
                                <>
                                    {text("intervalSec", t("monitors.check.interval"), {
                                        required: true,
                                        error: errors.intervalSec,
                                        hint: t("monitors.check.intervalHint", {
                                            min: MIN_INTERVAL_SEC.toString(),
                                            max: MAX_INTERVAL_SEC.toString()
                                        }),
                                        inputMode: "numeric",
                                        max: 4
                                    })}
                                    {text("timeoutSec", t("monitors.check.timeout"), {
                                        required: true,
                                        error: errors.timeoutMs,
                                        hint: t("monitors.check.timeoutHint"),
                                        inputMode: "decimal",
                                        max: 4
                                    })}
                                </>
                            )}
                            {text("failAfter", t("monitors.monitor.failAfter"), {
                                required: true,
                                error: errors.failAfter,
                                hint: t("monitors.monitor.failAfterHint"),
                                inputMode: "numeric",
                                max: 2
                            })}
                        </div>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {(["maintenanceStartsAt", "maintenanceEndsAt"] as const).map((key) => (
                                <Field
                                    key={key}
                                    label={t(`monitors.form.${key}`)}
                                    error={
                                        key === "maintenanceEndsAt" && errors.maintenanceEndsAt
                                            ? t("monitors.errors.endsBeforeStart")
                                            : null
                                    }
                                >
                                    {(fieldId) => (
                                        <DateInput
                                            id={fieldId}
                                            mode="datetime"
                                            value={values[key]}
                                            onChange={(event) => set({ [key]: event.target.value })}
                                        />
                                    )}
                                </Field>
                            ))}
                        </div>
                        {toggle(t("monitors.check.enabled"), values.enabled, (enabled) => set({ enabled }))}
                    </details>
                </>
            )}
        </MonitorForm>
    );
}
