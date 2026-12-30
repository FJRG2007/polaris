"use client";

/**
 * The dialogs that create and change things on a status page. Each validates
 * as the person types against the same schema the server action uses; an empty
 * required field is marked with a star and holds the button, never shown as an
 * error.
 */

import type { ZodTypeAny } from "zod";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    isDirty,
    Select,
    Switch,
    Textarea,
    useToast,
    DateInput
} from "@polaris/ui";
import { unwrap, useStatusT } from "./i18n";
import {
    componentInput,
    groupInput,
    normalizeTags,
    incidentInput,
    incidentUpdateInput,
    maintenanceInput,
    normalizeSlug,
    pageInput
} from "../model/schemas";
import { INCIDENT_IMPACTS, INCIDENT_STATES } from "../model/incidents";
import { HISTORY_WINDOWS, OVERRIDE_STATES } from "../model/uptime";
import { GROUP_COLLAPSE } from "../model/components";
import {
    openIncidentAction,
    postIncidentUpdateAction,
    saveComponentAction,
    saveGroupAction,
    saveMaintenanceAction,
    savePageAction
} from "../actions/manage";

type Values = Record<string, unknown>;

/** Which fields the schema refuses for these values, by field name. */
function fieldErrors(schema: ZodTypeAny, values: Values): Record<string, string> {
    const parsed = schema.safeParse(values);
    if (parsed.success) return {};
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (key && !errors[key]) errors[key] = issue.message;
    }
    return errors;
}

function blank(value: unknown): boolean {
    return value === "" || value === null || value === undefined;
}

export function Field({
    label,
    required,
    error,
    hint,
    children
}: {
    label: string;
    required?: boolean;
    error?: string | null;
    hint?: string;
    children: (id: string) => ReactNode;
}) {
    const id = useId();
    return (
        <div className="min-w-0 space-y-1">
            <label htmlFor={id} className="text-xs font-medium">
                {label}
                {required ? <span aria-hidden> *</span> : null}
            </label>
            {children(id)}
            {error ? (
                <p className="text-xs text-danger" role="alert">
                    {error}
                </p>
            ) : hint ? (
                <p className="text-xs text-muted-foreground">{hint}</p>
            ) : null}
        </div>
    );
}

/** A dialog with a form: validated values in, one action out. */
export function FormDialog({
    open,
    onOpenChange,
    title,
    schema,
    values,
    submitLabel,
    saved,
    blocked,
    onSubmit,
    children
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    schema: ZodTypeAny;
    values: Values;
    submitLabel: string;
    /** What is stored, in the shape of `values`, when this edits something:
     *  nothing to send until the form differs from it. */
    saved?: Values;
    /** Held for a reason the schema cannot see, such as a name still missing. */
    blocked?: boolean;
    onSubmit: () => Promise<void>;
    children: (errors: Record<string, string>) => ReactNode;
}) {
    const t = useStatusT();
    const toast = useToast();
    const [pending, setPending] = useState(false);
    const errors = fieldErrors(schema, values);
    const ready =
        Object.keys(errors).length === 0 &&
        !pending &&
        !blocked &&
        (saved === undefined || isDirty(saved, values));
    // An empty field is incomplete, not wrong: only a value that is there is
    // reported.
    const shown = Object.fromEntries(
        Object.entries(errors)
            .filter(([key]) => !blank(values[key]))
            .map(([key]) => [key, t("errors.fieldInvalid")])
    );
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                </DialogHeader>
                <form
                    className="space-y-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!ready) return;
                        setPending(true);
                        onSubmit()
                            .then(() => onOpenChange(false))
                            .catch((caught: Error) =>
                                toast.show({ title: t("errors.saveFailed"), body: caught.message })
                            )
                            .finally(() => setPending(false));
                    }}
                >
                    {children(shown)}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            aria-disabled={!ready}
                            className={ready ? undefined : "opacity-60"}
                        >
                            {submitLabel}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export interface PageFormValues {
    readonly id: string | null;
    readonly title: string;
    readonly slug: string;
    readonly description: string;
    readonly published: boolean;
    readonly subscribersEnabled: boolean;
    readonly historyDays: number;
}

export function PageDialog({
    open,
    onOpenChange,
    initial,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initial: PageFormValues;
    onSaved: (id: string) => void;
}) {
    const t = useStatusT();
    const [values, setValues] = useState(initial);
    const [slugTouched, setSlugTouched] = useState(Boolean(initial.id));
    useEffect(() => {
        if (open) {
            setValues(initial);
            setSlugTouched(Boolean(initial.id));
        }
    }, [open, initial]);
    const normalized = { ...values, slug: normalizeSlug(values.slug) };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={initial.id ? t("page.editTitle") : t("page.newTitle")}
            schema={pageInput}
            values={normalized}
            submitLabel={initial.id ? t("actions.save") : t("actions.create")}
            saved={initial.id ? { ...initial, slug: normalizeSlug(initial.slug) } : undefined}
            onSubmit={async () => {
                const saved = await unwrap(() => savePageAction(normalized), t("errors.generic"));
                onSaved(saved.id);
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("page.title")} required error={errors.title}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.title}
                                maxLength={80}
                                onChange={(event) => {
                                    const title = event.target.value;
                                    setValues((current) => ({
                                        ...current,
                                        title,
                                        slug: slugTouched
                                            ? current.slug
                                            : normalizeSlug(title).replace(/[^a-z0-9-]/g, "")
                                    }));
                                }}
                            />
                        )}
                    </Field>
                    <Field
                        label={t("page.slug")}
                        required
                        error={errors.slug ? t("errors.slug") : null}
                        hint={t("page.slugHint", { slug: normalized.slug || "..." })}
                    >
                        {(id) => (
                            <Input
                                id={id}
                                value={values.slug}
                                maxLength={50}
                                onChange={(event) => {
                                    setSlugTouched(true);
                                    setValues((current) => ({
                                        ...current,
                                        slug: event.target.value
                                    }));
                                }}
                            />
                        )}
                    </Field>
                    <Field label={t("page.description")} error={errors.description}>
                        {(id) => (
                            <Textarea
                                id={id}
                                value={values.description}
                                maxLength={500}
                                rows={2}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        description: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <Field label={t("page.history")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.historyDays.toString()}
                                onValueChange={(days) =>
                                    setValues((current) => ({
                                        ...current,
                                        historyDays: Number(days)
                                    }))
                                }
                                options={HISTORY_WINDOWS.map((days) => ({
                                    value: days.toString(),
                                    label: t("page.historyDays", { days: days.toString() })
                                }))}
                            />
                        )}
                    </Field>
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-xs font-medium">{t("page.published")}</p>
                            <p className="text-xs text-muted-foreground">
                                {t("page.publishedHint")}
                            </p>
                        </div>
                        <Switch
                            checked={values.published}
                            aria-label={t("page.published")}
                            onChange={(published) =>
                                setValues((current) => ({ ...current, published }))
                            }
                        />
                    </div>
                </>
            )}
        </FormDialog>
    );
}

export interface ComponentFormValues {
    readonly id: string | null;
    readonly name: string;
    readonly description: string;
    readonly groupId: string | null;
    readonly statusOverride: string | null;
    readonly link: string;
    readonly tags: readonly string[];
    readonly hidden: boolean;
}

export function GroupDialog({
    open,
    onOpenChange,
    pageId,
    initial,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pageId: string;
    initial: { id: string | null; name: string; collapse: string };
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [values, setValues] = useState(initial);
    useEffect(() => {
        if (open) setValues(initial);
    }, [open, initial]);
    const payload = { ...values, pageId };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={initial.id ? t("group.editTitle") : t("group.newTitle")}
            schema={groupInput}
            values={payload}
            submitLabel={initial.id ? t("actions.save") : t("actions.add")}
            saved={initial.id ? { ...initial, pageId } : undefined}
            onSubmit={async () => {
                await unwrap(() => saveGroupAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("component.name")} required error={errors.name}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.name}
                                maxLength={80}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        name: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <Field label={t("group.collapse")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.collapse}
                                onValueChange={(collapse) =>
                                    setValues((current) => ({ ...current, collapse }))
                                }
                                options={GROUP_COLLAPSE.map((value) => ({
                                    value,
                                    label: t(`group.collapseOptions.${value}`)
                                }))}
                            />
                        )}
                    </Field>
                </>
            )}
        </FormDialog>
    );
}

export function ComponentDialog({
    open,
    onOpenChange,
    pageId,
    initial,
    groups,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pageId: string;
    initial: ComponentFormValues;
    groups: readonly { id: string; name: string }[];
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [values, setValues] = useState(initial);
    const [tags, setTags] = useState(initial.tags.join(", "));
    useEffect(() => {
        if (open) {
            setValues(initial);
            setTags(initial.tags.join(", "));
        }
    }, [open, initial]);
    const payload = { ...values, tags: normalizeTags(tags), pageId };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={initial.id ? t("component.editTitle") : t("component.newTitle")}
            schema={componentInput}
            values={payload}
            submitLabel={initial.id ? t("actions.save") : t("actions.add")}
            saved={initial.id ? { ...initial, pageId } : undefined}
            onSubmit={async () => {
                await unwrap(() => saveComponentAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("component.name")} required error={errors.name}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.name}
                                maxLength={80}
                                placeholder={t("component.namePlaceholder")}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        name: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <Field label={t("component.description")} error={errors.description}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.description}
                                maxLength={300}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        description: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <Field label={t("component.status")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.statusOverride ?? "auto"}
                                onValueChange={(state) =>
                                    setValues((current) => ({
                                        ...current,
                                        statusOverride: state === "auto" ? null : state
                                    }))
                                }
                                options={[
                                    { value: "auto", label: t("component.automatic") },
                                    ...OVERRIDE_STATES.map((state) => ({
                                        value: state,
                                        label: t(`state.${state}`)
                                    }))
                                ]}
                            />
                        )}
                    </Field>
                    {groups.length > 0 ? (
                        <Field label={t("component.group")}>
                            {(id) => (
                                <Select
                                    id={id}
                                    value={values.groupId ?? "none"}
                                    onValueChange={(group) =>
                                        setValues((current) => ({
                                            ...current,
                                            groupId: group === "none" ? null : group
                                        }))
                                    }
                                    options={[
                                        { value: "none", label: t("component.noGroup") },
                                        ...groups.map((group) => ({
                                            value: group.id,
                                            label: group.name
                                        }))
                                    ]}
                                />
                            )}
                        </Field>
                    ) : null}
                    <Field label={t("component.link")} error={errors.link}>
                        {(id) => (
                            <Input
                                id={id}
                                type="url"
                                value={values.link}
                                maxLength={500}
                                placeholder="https://"
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        link: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <Field
                        label={t("component.tags")}
                        error={errors.tags}
                        hint={t("component.tagsHint")}
                    >
                        {(id) => (
                            <Input
                                id={id}
                                value={tags}
                                onChange={(event) => setTags(event.target.value)}
                            />
                        )}
                    </Field>
                    <div className="flex items-center justify-between gap-3">
                        <p className="min-w-0 text-xs font-medium">{t("component.hidden")}</p>
                        <Switch
                            checked={values.hidden}
                            aria-label={t("component.hidden")}
                            onChange={(hidden) => setValues((current) => ({ ...current, hidden }))}
                        />
                    </div>
                </>
            )}
        </FormDialog>
    );
}

function ComponentPicker({
    components,
    selected,
    onChange
}: {
    components: readonly { id: string; name: string }[];
    selected: readonly string[];
    onChange: (ids: string[]) => void;
}) {
    const t = useStatusT();
    if (components.length === 0) return null;
    return (
        <fieldset className="space-y-1">
            <legend className="text-xs font-medium">{t("incident.components")}</legend>
            <div className="flex flex-wrap gap-1.5">
                {components.map((component) => {
                    const on = selected.includes(component.id);
                    return (
                        <button
                            key={component.id}
                            type="button"
                            aria-pressed={on}
                            onClick={() =>
                                onChange(
                                    on
                                        ? selected.filter((id) => id !== component.id)
                                        : [...selected, component.id]
                                )
                            }
                            className={cn(
                                "max-w-full truncate rounded-full border px-2.5 py-0.5 text-xs",
                                on
                                    ? "border-primary bg-primary/10 text-foreground"
                                    : "border-border text-muted-foreground"
                            )}
                        >
                            {component.name}
                        </button>
                    );
                })}
            </div>
        </fieldset>
    );
}

/** Whether this goes out to the page's subscribers. */
function NotifyChoice({
    checked,
    onChange
}: {
    checked: boolean;
    onChange: (checked: boolean) => void;
}) {
    const t = useStatusT();
    return (
        <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-xs font-medium">{t("subscribers.notify")}</p>
            <Switch checked={checked} aria-label={t("subscribers.notify")} onChange={onChange} />
        </div>
    );
}

export function IncidentDialog({
    open,
    onOpenChange,
    pageId,
    components,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pageId: string;
    components: readonly { id: string; name: string }[];
    onSaved: () => void;
}) {
    const t = useStatusT();
    const empty = {
        title: "",
        impact: "minor",
        state: "investigating",
        body: "",
        componentIds: [] as string[],
        notify: true
    };
    const [values, setValues] = useState(empty);
    useEffect(() => {
        if (open) setValues(empty);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);
    const payload = { ...values, pageId };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={t("incident.newTitle")}
            schema={incidentInput}
            values={payload}
            submitLabel={t("incident.post")}
            onSubmit={async () => {
                await unwrap(() => openIncidentAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("incident.title")} required error={errors.title}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.title}
                                maxLength={120}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        title: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label={t("incident.impact")} required>
                            {(id) => (
                                <Select
                                    id={id}
                                    value={values.impact}
                                    onValueChange={(impact) =>
                                        setValues((current) => ({ ...current, impact }))
                                    }
                                    options={INCIDENT_IMPACTS.map((impact) => ({
                                        value: impact,
                                        label: t(`impact.${impact}`)
                                    }))}
                                />
                            )}
                        </Field>
                        <Field label={t("incident.state")} required>
                            {(id) => (
                                <Select
                                    id={id}
                                    value={values.state}
                                    onValueChange={(state) =>
                                        setValues((current) => ({ ...current, state }))
                                    }
                                    options={INCIDENT_STATES.map((state) => ({
                                        value: state,
                                        label: t(`incidentState.${state}`)
                                    }))}
                                />
                            )}
                        </Field>
                    </div>
                    <ComponentPicker
                        components={components}
                        selected={values.componentIds}
                        onChange={(componentIds) =>
                            setValues((current) => ({ ...current, componentIds }))
                        }
                    />
                    <Field label={t("incident.message")} required error={errors.body}>
                        {(id) => (
                            <Textarea
                                id={id}
                                rows={4}
                                maxLength={2000}
                                value={values.body}
                                placeholder={t("incident.messagePlaceholder")}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        body: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <NotifyChoice
                        checked={values.notify}
                        onChange={(notify) => setValues((current) => ({ ...current, notify }))}
                    />
                </>
            )}
        </FormDialog>
    );
}

export function UpdateDialog({
    open,
    onOpenChange,
    incident,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    incident: { id: string; title: string; state: string } | null;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [values, setValues] = useState({ state: "identified", body: "", notify: true });
    useEffect(() => {
        if (open && incident) {
            setValues({
                state: incident.state === "resolved" ? "investigating" : incident.state,
                body: "",
                notify: true
            });
        }
    }, [open, incident]);
    if (!incident) return null;
    const allowed = incident.state === "resolved" ? (["investigating"] as const) : INCIDENT_STATES;
    const payload = { ...values, incidentId: incident.id };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={t("incident.updateTitle", { title: incident.title })}
            schema={incidentUpdateInput}
            values={payload}
            submitLabel={t("incident.post")}
            onSubmit={async () => {
                await unwrap(() => postIncidentUpdateAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("incident.state")} required>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.state}
                                onValueChange={(state) =>
                                    setValues((current) => ({ ...current, state }))
                                }
                                options={allowed.map((state) => ({
                                    value: state,
                                    label: t(`incidentState.${state}`)
                                }))}
                            />
                        )}
                    </Field>
                    <Field label={t("incident.message")} required error={errors.body}>
                        {(id) => (
                            <Textarea
                                id={id}
                                rows={4}
                                maxLength={2000}
                                value={values.body}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        body: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <NotifyChoice
                        checked={values.notify}
                        onChange={(notify) => setValues((current) => ({ ...current, notify }))}
                    />
                </>
            )}
        </FormDialog>
    );
}

/** A `datetime-local` value for an instant, in the browser's zone. */
function localInput(at: Date): string {
    const shifted = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
    return shifted.toISOString().slice(0, 16);
}

export function MaintenanceDialog({
    open,
    onOpenChange,
    pageId,
    components,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pageId: string;
    components: readonly { id: string; name: string }[];
    onSaved: () => void;
}) {
    const t = useStatusT();
    const fresh = () => {
        const start = new Date(Date.now() + 60 * 60_000);
        start.setMinutes(0, 0, 0);
        return {
            title: "",
            body: "",
            componentIds: [] as string[],
            notify: true,
            startsAt: localInput(start),
            endsAt: localInput(new Date(start.getTime() + 60 * 60_000))
        };
    };
    const [values, setValues] = useState(fresh);
    useEffect(() => {
        if (open) setValues(fresh());
    }, [open]);
    const payload = {
        ...values,
        pageId,
        startsAt: values.startsAt ? new Date(values.startsAt).toISOString() : "",
        endsAt: values.endsAt ? new Date(values.endsAt).toISOString() : ""
    };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={t("maintenance.newTitle")}
            schema={maintenanceInput}
            values={payload}
            submitLabel={t("maintenance.schedule")}
            onSubmit={async () => {
                await unwrap(() => saveMaintenanceAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("maintenance.title")} required error={errors.title}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.title}
                                maxLength={120}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        title: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label={t("maintenance.starts")} required>
                            {(id) => (
                                <DateInput
                                    id={id}
                                    mode="datetime"
                                    value={values.startsAt}
                                    onChange={(event) =>
                                        setValues((current) => ({
                                            ...current,
                                            startsAt: event.target.value
                                        }))
                                    }
                                />
                            )}
                        </Field>
                        <Field
                            label={t("maintenance.ends")}
                            required
                            error={errors.endsAt ? t("errors.endsBeforeStart") : null}
                        >
                            {(id) => (
                                <DateInput
                                    id={id}
                                    mode="datetime"
                                    value={values.endsAt}
                                    onChange={(event) =>
                                        setValues((current) => ({
                                            ...current,
                                            endsAt: event.target.value
                                        }))
                                    }
                                />
                            )}
                        </Field>
                    </div>
                    <ComponentPicker
                        components={components}
                        selected={values.componentIds}
                        onChange={(componentIds) =>
                            setValues((current) => ({ ...current, componentIds }))
                        }
                    />
                    <Field label={t("maintenance.details")} error={errors.body}>
                        {(id) => (
                            <Textarea
                                id={id}
                                rows={3}
                                maxLength={2000}
                                value={values.body}
                                onChange={(event) =>
                                    setValues((current) => ({
                                        ...current,
                                        body: event.target.value
                                    }))
                                }
                            />
                        )}
                    </Field>
                    <NotifyChoice
                        checked={values.notify}
                        onChange={(notify) => setValues((current) => ({ ...current, notify }))}
                    />
                </>
            )}
        </FormDialog>
    );
}
