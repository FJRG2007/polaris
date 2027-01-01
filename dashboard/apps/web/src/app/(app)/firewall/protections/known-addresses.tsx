"use client";

/**
 * The addresses a service answers: written by hand or taken from its own traffic, each
 * with the label rules call it by.
 *
 * Taking them from traffic shows what was found before adding any of it, because an
 * address somebody probed and got an answer from is in the traffic too.
 */

import * as core from "@polaris/core";
import { useEffect, useState, type ReactNode } from "react";
import { suggestEndpointsAction } from "../endpoint-actions";
import { Pencil, Plus, Trash2, Waypoints } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Badge,
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    Skeleton,
    useResetOnOpen
} from "@polaris/ui";

/** Past this many the list is worth searching. */
const SEARCH_FROM = 8;

type Endpoint = core.WafEndpoint;

export function KnownAddresses({
    scopeType,
    scopeId,
    endpoints,
    onChange
}: {
    scopeType: "application" | "site";
    scopeId: string;
    endpoints: readonly Endpoint[];
    onChange: (next: Endpoint[]) => void;
}) {
    const t = useTranslations("firewall");
    const [form, setForm] = useState<{ index: number | null } | null>(null);
    const [fromTraffic, setFromTraffic] = useState(false);
    const [search, setSearch] = useState("");
    const full = endpoints.length >= core.WAF_ENDPOINTS_MAX;
    const editing = form?.index ?? null;
    const wanted = search.trim().toLowerCase();
    const rows = endpoints
        .map((endpoint, index) => ({ endpoint, index }))
        .filter(
            ({ endpoint }) =>
                endpoint.path.toLowerCase().includes(wanted) || endpoint.label.includes(wanted)
        );

    return (
        <div className="flex flex-col gap-3">
            {endpoints.length > SEARCH_FROM ? (
                <Input
                    type="search"
                    value={search}
                    placeholder={t("endpoints.search")}
                    aria-label={t("endpoints.search")}
                    onChange={(event) => setSearch(event.target.value)}
                />
            ) : null}
            {rows.length === 0 ? (
                <p className={`${settingType.body} text-muted-foreground`}>
                    {t(endpoints.length === 0 ? "endpoints.empty" : "endpoints.none")}
                </p>
            ) : (
                <ul className="max-h-96 divide-y divide-border overflow-y-auto overscroll-contain rounded-md border border-border">
                    {rows.map(({ endpoint, index }) => (
                        <li
                            key={`${index}:${endpoint.path}`}
                            className="flex items-center justify-between gap-3 px-3 py-2"
                        >
                            <Address endpoint={endpoint}>
                                {endpoint.label ? <Badge>{endpoint.label}</Badge> : null}
                            </Address>
                            <div className="flex shrink-0 items-center gap-1">
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`${t("list.edit")}: ${endpoint.path}`}
                                    title={t("list.edit")}
                                    onClick={() => setForm({ index })}
                                >
                                    <Pencil className="size-4" />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`${t("list.delete")}: ${endpoint.path}`}
                                    title={t("list.delete")}
                                    onClick={() => onChange(endpoints.filter((_, at) => at !== index))}
                                >
                                    <Trash2 className="size-4" />
                                </Button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
                {full ? (
                    <span className={settingType.hint}>
                        {t("endpoints.full", { max: core.WAF_ENDPOINTS_MAX })}
                    </span>
                ) : null}
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={full}
                    onClick={() => setFromTraffic(true)}
                >
                    <Waypoints className="size-4" /> {t("endpoints.fromTraffic")}
                </Button>
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={full}
                    onClick={() => setForm({ index: null })}
                >
                    <Plus className="size-4" /> {t("endpoints.add")}
                </Button>
            </div>
            <AddressDialog
                open={form !== null}
                endpoint={editing === null ? null : (endpoints[editing] ?? null)}
                onClose={() => setForm(null)}
                onSave={(endpoint) => {
                    onChange(
                        editing === null
                            ? [...endpoints, endpoint]
                            : endpoints.map((held, at) => (at === editing ? endpoint : held))
                    );
                    setForm(null);
                }}
            />
            <TrafficDialog
                open={fromTraffic}
                scopeType={scopeType}
                scopeId={scopeId}
                endpoints={endpoints}
                onClose={() => setFromTraffic(false)}
                onAdd={(found) => {
                    onChange([...endpoints, ...found].slice(0, core.WAF_ENDPOINTS_MAX));
                    setFromTraffic(false);
                }}
            />
        </div>
    );
}

/** A path with its methods under it. */
function Address({
    endpoint,
    children
}: {
    endpoint: Pick<Endpoint, "path" | "methods">;
    children?: ReactNode;
}) {
    const t = useTranslations("firewall");
    return (
        <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
                <code className="min-w-0 truncate font-mono text-sm" title={endpoint.path}>
                    {endpoint.path}
                </code>
                {children}
            </div>
            <p className={`${settingType.hint} break-words`}>
                {endpoint.methods.length > 0
                    ? endpoint.methods.join(", ")
                    : t("protections.limits.allMethods")}
            </p>
        </div>
    );
}

const EMPTY: Endpoint = { path: "", methods: [], label: "" };

function AddressDialog({
    open,
    endpoint,
    onClose,
    onSave
}: {
    open: boolean;
    endpoint: Endpoint | null;
    onClose: () => void;
    onSave: (endpoint: Endpoint) => void;
}) {
    const t = useTranslations("firewall");
    const tcommon = useTranslations("common");
    const [draft, setDraft] = useState<Endpoint>(EMPTY);
    useResetOnOpen(open, () => setDraft(endpoint ?? EMPTY));
    const set = (part: Partial<Endpoint>) => setDraft((current) => ({ ...current, ...part }));
    const parsed = core.wafEndpointSchema.safeParse(draft);
    const wrong = new Set(parsed.success ? [] : parsed.error.issues.map((one) => one.path[0]));
    const badPath = draft.path.trim() !== "" && wrong.has("path");

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t(endpoint ? "endpoints.edit" : "endpoints.add")}</DialogTitle>
                    <DialogDescription>{t("endpoints.pathHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (parsed.success) onSave(parsed.data);
                    }}
                >
                    <Field
                        label={`${t("protections.limits.path")} *`}
                        error={badPath ? t("endpoints.invalidPath") : null}
                    >
                        <Input
                            value={draft.path}
                            maxLength={300}
                            spellCheck={false}
                            placeholder="/orders/{id}"
                            aria-label={t("protections.limits.path")}
                            aria-invalid={badPath || undefined}
                            onChange={(event) => set({ path: event.target.value })}
                        />
                    </Field>
                    <Field
                        label={t("protections.limits.methods")}
                        hint={draft.methods.length === 0 ? t("protections.limits.allMethods") : undefined}
                    >
                        <div className="flex flex-wrap gap-x-4 gap-y-2">
                            {core.WAF_ENDPOINT_METHODS.map((method) => (
                                <label
                                    key={method}
                                    className={`${settingType.body} flex cursor-pointer items-center gap-1.5`}
                                >
                                    <Checkbox
                                        checked={draft.methods.includes(method)}
                                        onChange={(event) =>
                                            set({
                                                methods: event.target.checked
                                                    ? [...draft.methods, method]
                                                    : draft.methods.filter((entry) => entry !== method)
                                            })
                                        }
                                    />
                                    {method}
                                </label>
                            ))}
                        </div>
                    </Field>
                    <Field
                        label={t("endpoints.label")}
                        hint={t("endpoints.labelHint")}
                        error={wrong.has("label") ? t("endpoints.invalidLabel") : null}
                    >
                        <Input
                            value={draft.label}
                            maxLength={40}
                            aria-label={t("endpoints.label")}
                            aria-invalid={wrong.has("label") || undefined}
                            onChange={(event) => set({ label: event.target.value })}
                        />
                    </Field>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success}>
                            {tcommon("actions.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function TrafficDialog({
    open,
    scopeType,
    scopeId,
    endpoints,
    onClose,
    onAdd
}: {
    open: boolean;
    scopeType: "application" | "site";
    scopeId: string;
    endpoints: readonly Endpoint[];
    onClose: () => void;
    onAdd: (found: Endpoint[]) => void;
}) {
    const t = useTranslations("firewall");
    const tcommon = useTranslations("common");
    const [found, setFound] = useState<core.SuggestedEndpoint[] | null>(null);
    const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(open, () => {
        setFound(null);
        setLeft(new Set());
        setError(null);
    });

    useEffect(() => {
        if (!open) return;
        let active = true;
        void suggestEndpointsAction({ scopeType, scopeId, listed: [...endpoints] })
            .catch(() => ({ found: undefined, error: t("endpoints.errors.traffic") }))
            .then((answer) => {
                if (!active) return;
                if (answer.found) setFound(answer.found);
                else setError(answer.error ?? t("endpoints.errors.traffic"));
            });
        return () => {
            active = false;
        };
        // Read once each time it opens: the list behind it does not change meanwhile.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, scopeType, scopeId]);

    const chosen = (found ?? []).filter((one) => !left.has(one.path));

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("endpoints.fromTraffic")}</DialogTitle>
                    <DialogDescription>{t("endpoints.trafficHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : found === null ? (
                        <div className="flex flex-col gap-2" aria-busy="true">
                            <Skeleton className="h-11 w-full" />
                            <Skeleton className="h-11 w-full" />
                            <Skeleton className="h-11 w-full" />
                        </div>
                    ) : found.length === 0 ? (
                        <p className={`${settingType.body} text-muted-foreground`}>
                            {t("endpoints.nothingNew")}
                        </p>
                    ) : (
                        <ul className="max-h-80 divide-y divide-border overflow-y-auto overscroll-contain rounded-md border border-border">
                            {found.map((one) => (
                                <li key={one.path}>
                                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2">
                                        <Checkbox
                                            checked={!left.has(one.path)}
                                            aria-label={one.path}
                                            onChange={(event) => {
                                                const next = new Set(left);
                                                if (event.target.checked) next.delete(one.path);
                                                else next.add(one.path);
                                                setLeft(next);
                                            }}
                                        />
                                        <Address endpoint={one} />
                                        <span className={`${settingType.hint} shrink-0 tabular-nums`}>
                                            {t("endpoints.requests", { count: one.requests })}
                                        </span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button
                            type="button"
                            disabled={chosen.length === 0}
                            onClick={() =>
                                onAdd(chosen.map(({ path, methods }) => ({ path, methods, label: "" })))
                            }
                        >
                            {t("endpoints.addFound", { count: chosen.length })}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function Field({
    label,
    hint,
    error,
    children
}: {
    label: string;
    hint?: string;
    error?: string | null;
    children: ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <span className={`${settingType.hint} font-medium`}>{label}</span>
            {children}
            {error ? (
                <span role="alert" className={settingType.error}>
                    {error}
                </span>
            ) : hint ? (
                <span className={settingType.hint}>{hint}</span>
            ) : null}
        </div>
    );
}
