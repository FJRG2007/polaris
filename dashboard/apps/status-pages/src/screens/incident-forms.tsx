"use client";

/** The dialogs for incidents, their templates and maintenance windows. */

import type { PageDetail } from "../lib/manage";
import { unwrap, useStatusLocale, useStatusT } from "./i18n";
import { DateInput, Input, Select, Textarea } from "@polaris/ui";
import { useEffect, useState, type ComponentProps } from "react";
import { ComponentPicker, Field, FormDialog, NotifyChoice } from "./forms";
import {
    incidentEditInput,
    incidentInput,
    maintenanceInput,
    noteInput,
    templateInput
} from "../model/schemas";
import {
    COMPONENT_IMPACTS,
    INCIDENT_IMPACTS,
    INCIDENT_STATES,
    RECURRENCES,
    fillTemplate,
    type ComponentImpact
} from "../model/incidents";
import {
    editIncidentAction,
    openIncidentAction,
    saveMaintenanceAction,
    saveTemplateAction
} from "../actions/manage";

type Incident = PageDetail["incidents"][number];
type Window = PageDetail["maintenance"][number];
type Template = PageDetail["templates"][number];
type Services = readonly { id: string; name: string }[];

/** A `datetime-local` value for an instant, in the browser's zone. */
function localInput(at: Date): string {
    const shifted = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
    return shifted.toISOString().slice(0, 16);
}

/** The instant a `datetime-local` value names; null when it is empty. */
function instant(value: string): string | null {
    return value ? new Date(value).toISOString() : null;
}

function Text({
    label,
    required,
    error,
    hint,
    value,
    onChange,
    rows,
    maxLength
}: {
    label: string;
    required?: boolean;
    error?: string;
    hint?: string;
    value: string;
    onChange: (value: string) => void;
    /** More than zero draws a text area. */
    rows?: number;
    maxLength: number;
}) {
    return (
        <Field label={label} required={required} error={error} hint={hint}>
            {(id) =>
                rows ? (
                    <Textarea
                        id={id}
                        rows={rows}
                        maxLength={maxLength}
                        value={value}
                        onChange={(event) => onChange(event.target.value)}
                    />
                ) : (
                    <Input
                        id={id}
                        maxLength={maxLength}
                        value={value}
                        onChange={(event) => onChange(event.target.value)}
                    />
                )
            }
        </Field>
    );
}

function Choice({
    label,
    value,
    options,
    onChange
}: {
    label: string;
    value: string;
    options: ComponentProps<typeof Select>["options"];
    onChange: (value: string) => void;
}) {
    return (
        <Field label={label}>
            {(id) => <Select id={id} value={value} onValueChange={onChange} options={options} />}
        </Field>
    );
}

function When({
    label,
    required,
    error,
    hint,
    value,
    onChange
}: {
    label: string;
    required?: boolean;
    error?: string | null;
    hint?: string;
    value: string;
    onChange: (value: string) => void;
}) {
    return (
        <Field label={label} required={required} error={error} hint={hint}>
            {(id) => (
                <DateInput
                    id={id}
                    mode="datetime"
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                />
            )}
        </Field>
    );
}

/** Which components an incident touches, and how each one stands meanwhile. */
function Impacts({
    services,
    ids,
    impacts,
    onChange
}: {
    services: Services;
    ids: readonly string[];
    impacts: Readonly<Record<string, ComponentImpact>>;
    onChange: (ids: string[], impacts: Record<string, ComponentImpact>) => void;
}) {
    const t = useStatusT();
    return (
        <>
            <ComponentPicker
                components={services}
                selected={ids}
                onChange={(next) => onChange(next, { ...impacts })}
            />
            {services
                .filter((service) => ids.includes(service.id))
                .map((service) => (
                    <Choice
                        key={service.id}
                        label={service.name}
                        value={impacts[service.id] ?? "none"}
                        options={[
                            { value: "none", label: t("incident.noChange") },
                            ...COMPONENT_IMPACTS.map((impact) => ({
                                value: impact,
                                label: t(`state.${impact}`)
                            }))
                        ]}
                        onChange={(value) => {
                            const next = { ...impacts };
                            if (value === "none") delete next[service.id];
                            else next[service.id] = value as ComponentImpact;
                            onChange([...ids], next);
                        }}
                    />
                ))}
        </>
    );
}

/** Reports a new incident, or corrects the one given. */
export function IncidentDialog({
    open,
    onOpenChange,
    pageId,
    components,
    templates,
    incident,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pageId: string;
    components: Services;
    templates: readonly Template[];
    incident: Incident | null;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const locale = useStatusLocale();
    const fresh = () => ({
        title: incident?.title ?? "",
        impact: incident?.impact ?? "minor",
        state: "investigating",
        body: "",
        componentIds: [...(incident?.componentIds ?? [])],
        componentImpacts: { ...(incident?.componentImpacts ?? {}) } as Record<
            string,
            ComponentImpact
        >,
        startedAt: incident ? localInput(new Date(incident.startedAt)) : "",
        resolvedAt: incident?.resolvedAt ? localInput(new Date(incident.resolvedAt)) : "",
        commander: incident?.commander ?? "",
        postmortem: incident?.postmortem ?? "",
        notify: true
    });
    const [values, setValues] = useState(fresh);
    useEffect(() => {
        if (open) setValues(fresh());
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, incident?.id]);
    const set = (patch: Partial<typeof values>) =>
        setValues((current) => ({ ...current, ...patch }));
    const times = { startedAt: instant(values.startedAt), resolvedAt: instant(values.resolvedAt) };
    const payload = incident
        ? { ...values, ...times, id: incident.id }
        : { ...values, ...times, pageId };
    const ended = incident ? incident.resolvedAt !== null : values.state === "resolved";
    const applyTemplate = (id: string) => {
        const template = templates.find((entry) => entry.id === id);
        if (!template) return;
        const known = {
            components: components
                .filter((service) => values.componentIds.includes(service.id))
                .map((service) => service.name)
                .join(", "),
            date: new Date().toLocaleDateString(locale),
            time: new Date().toLocaleTimeString(locale, { timeStyle: "short" })
        };
        // A variable with nothing to say yet stays as written.
        const usable = Object.fromEntries(Object.entries(known).filter(([, value]) => value));
        set({
            title: fillTemplate(template.title, usable).slice(0, 120),
            body: fillTemplate(template.body, usable).slice(0, 2000),
            impact: template.impact
        });
    };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={incident ? t("incident.editTitle") : t("incident.newTitle")}
            schema={incident ? incidentEditInput : incidentInput}
            values={payload}
            submitLabel={incident ? t("actions.save") : t("incident.post")}
            onSubmit={async () => {
                await unwrap(
                    () => (incident ? editIncidentAction(payload) : openIncidentAction(payload)),
                    t("errors.generic")
                );
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    {!incident && templates.length > 0 ? (
                        <Choice
                            label={t("template.use")}
                            value="none"
                            options={[
                                { value: "none", label: t("template.blank") },
                                ...templates.map((entry) => ({
                                    value: entry.id,
                                    label: entry.name
                                }))
                            ]}
                            onChange={applyTemplate}
                        />
                    ) : null}
                    <Text
                        label={t("incident.title")}
                        required
                        error={errors.title}
                        value={values.title}
                        maxLength={120}
                        onChange={(title) => set({ title })}
                    />
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Choice
                            label={t("incident.impact")}
                            value={values.impact}
                            options={INCIDENT_IMPACTS.map((impact) => ({
                                value: impact,
                                label: t(`impact.${impact}`)
                            }))}
                            onChange={(impact) => set({ impact })}
                        />
                        {incident ? null : (
                            <Choice
                                label={t("incident.state")}
                                value={values.state}
                                options={INCIDENT_STATES.map((state) => ({
                                    value: state,
                                    label: t(`incidentState.${state}`)
                                }))}
                                onChange={(state) => set({ state })}
                            />
                        )}
                        <When
                            label={t("incident.started")}
                            required={Boolean(incident)}
                            hint={incident ? undefined : t("incident.startedHint")}
                            error={errors.startedAt ? t("errors.fieldInvalid") : null}
                            value={values.startedAt}
                            onChange={(startedAt) => set({ startedAt })}
                        />
                        {ended ? (
                            <When
                                label={t("incident.ended")}
                                error={errors.resolvedAt ? t("errors.fieldInvalid") : null}
                                value={values.resolvedAt}
                                onChange={(resolvedAt) => set({ resolvedAt })}
                            />
                        ) : null}
                    </div>
                    <Impacts
                        services={components}
                        ids={values.componentIds}
                        impacts={values.componentImpacts}
                        onChange={(componentIds, componentImpacts) =>
                            set({ componentIds, componentImpacts })
                        }
                    />
                    {incident ? (
                        <>
                            <Text
                                label={t("incident.commander")}
                                error={errors.commander}
                                value={values.commander}
                                maxLength={80}
                                onChange={(commander) => set({ commander })}
                            />
                            <Text
                                label={t("incident.postmortem")}
                                hint={t("incident.markdown")}
                                error={errors.postmortem}
                                value={values.postmortem}
                                rows={6}
                                maxLength={10_000}
                                onChange={(postmortem) => set({ postmortem })}
                            />
                        </>
                    ) : (
                        <>
                            <Text
                                label={t("incident.message")}
                                required
                                hint={t("incident.markdown")}
                                error={errors.body}
                                value={values.body}
                                rows={4}
                                maxLength={2000}
                                onChange={(body) => set({ body })}
                            />
                            <NotifyChoice
                                checked={values.notify}
                                onChange={(notify) => set({ notify })}
                            />
                        </>
                    )}
                </>
            )}
        </FormDialog>
    );
}

export interface Note {
    readonly id: string;
    readonly title: string;
    readonly body: string;
    /** Whether telling subscribers is offered. */
    readonly announce: boolean;
}

/** One message: a correction to an update, or news on a maintenance window. */
export function NoteDialog({
    note,
    onClose,
    send,
    onSaved
}: {
    note: Note;
    onClose: () => void;
    send: (input: unknown) => Promise<{ error?: string }>;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [body, setBody] = useState(note.body);
    const [notify, setNotify] = useState(note.announce);
    const payload = { id: note.id, body, notify: note.announce && notify };
    return (
        <FormDialog
            open
            onOpenChange={(open) => !open && onClose()}
            title={note.title}
            schema={noteInput}
            values={payload}
            saved={note.announce ? undefined : { id: note.id, body: note.body, notify: false }}
            submitLabel={note.announce ? t("incident.post") : t("actions.save")}
            onSubmit={async () => {
                await unwrap(() => send(payload) as never, t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Text
                        label={t("incident.message")}
                        required
                        hint={t("incident.markdown")}
                        error={errors.body}
                        value={body}
                        rows={4}
                        maxLength={2000}
                        onChange={setBody}
                    />
                    {note.announce ? (
                        <NotifyChoice checked={notify} onChange={setNotify} />
                    ) : null}
                </>
            )}
        </FormDialog>
    );
}

export function TemplateDialog({
    pageId,
    template,
    onClose,
    onSaved
}: {
    pageId: string;
    template: Template | { id: null; name: ""; title: ""; body: ""; impact: "minor" };
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [values, setValues] = useState({ ...template });
    const set = (patch: Partial<typeof values>) =>
        setValues((current) => ({ ...current, ...patch }) as typeof values);
    const payload = { ...values, pageId };
    return (
        <FormDialog
            open
            onOpenChange={(open) => !open && onClose()}
            title={template.id ? t("template.editTitle") : t("template.newTitle")}
            schema={templateInput}
            values={payload}
            saved={template.id ? { ...template, pageId } : undefined}
            submitLabel={template.id ? t("actions.save") : t("actions.add")}
            onSubmit={async () => {
                await unwrap(() => saveTemplateAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Text
                        label={t("component.name")}
                        required
                        error={errors.name}
                        value={values.name}
                        maxLength={80}
                        onChange={(name) => set({ name })}
                    />
                    <Text
                        label={t("incident.title")}
                        required
                        error={errors.title}
                        value={values.title}
                        maxLength={120}
                        onChange={(title) => set({ title })}
                    />
                    <Choice
                        label={t("incident.impact")}
                        value={values.impact}
                        options={INCIDENT_IMPACTS.map((impact) => ({
                            value: impact,
                            label: t(`impact.${impact}`)
                        }))}
                        onChange={(impact) => set({ impact: impact as "minor" })}
                    />
                    <Text
                        label={t("incident.message")}
                        required
                        hint={t("template.variables")}
                        error={errors.body}
                        value={values.body}
                        rows={4}
                        maxLength={2000}
                        onChange={(body) => set({ body })}
                    />
                </>
            )}
        </FormDialog>
    );
}

/** Schedules a window, or changes the one given. */
export function MaintenanceDialog({
    open,
    onOpenChange,
    pageId,
    components,
    window: existing,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pageId: string;
    components: Services;
    window: Window | null;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const fresh = () => {
        const start = existing ? new Date(existing.startsAt) : new Date(Date.now() + 60 * 60_000);
        if (!existing) start.setMinutes(0, 0, 0);
        const end = existing ? new Date(existing.endsAt) : new Date(start.getTime() + 60 * 60_000);
        return {
            title: existing?.title ?? "",
            body: existing?.body ?? "",
            componentIds: [...(existing?.componentIds ?? [])],
            notify: existing?.notify ?? true,
            startsAt: localInput(start),
            endsAt: localInput(end),
            recurrence: existing?.recurrence ?? "",
            recurrenceUntil: existing?.recurrenceUntil
                ? localInput(new Date(existing.recurrenceUntil))
                : ""
        };
    };
    const [values, setValues] = useState(fresh);
    useEffect(() => {
        if (open) setValues(fresh());
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, existing?.id]);
    const set = (patch: Partial<typeof values>) =>
        setValues((current) => ({ ...current, ...patch }));
    const payload = {
        ...values,
        id: existing?.id ?? null,
        pageId,
        startsAt: instant(values.startsAt) ?? "",
        endsAt: instant(values.endsAt) ?? "",
        recurrenceUntil: instant(values.recurrenceUntil)
    };
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={existing ? t("maintenance.editTitle") : t("maintenance.newTitle")}
            schema={maintenanceInput}
            values={payload}
            submitLabel={existing ? t("actions.save") : t("maintenance.schedule")}
            onSubmit={async () => {
                await unwrap(() => saveMaintenanceAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Text
                        label={t("maintenance.title")}
                        required
                        error={errors.title}
                        value={values.title}
                        maxLength={120}
                        onChange={(title) => set({ title })}
                    />
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <When
                            label={t("maintenance.starts")}
                            required
                            value={values.startsAt}
                            onChange={(startsAt) => set({ startsAt })}
                        />
                        <When
                            label={t("maintenance.ends")}
                            required
                            error={errors.endsAt ? t("errors.endsBeforeStart") : null}
                            value={values.endsAt}
                            onChange={(endsAt) => set({ endsAt })}
                        />
                        <Choice
                            label={t("maintenance.repeat")}
                            value={values.recurrence || "none"}
                            options={[
                                { value: "none", label: t("maintenance.repeats.none") },
                                ...RECURRENCES.map((value) => ({
                                    value,
                                    label: t(`maintenance.repeats.${value}`)
                                }))
                            ]}
                            onChange={(value) =>
                                set({ recurrence: value === "none" ? "" : value })
                            }
                        />
                        {values.recurrence ? (
                            <When
                                label={t("maintenance.until")}
                                value={values.recurrenceUntil}
                                onChange={(recurrenceUntil) => set({ recurrenceUntil })}
                            />
                        ) : null}
                    </div>
                    <ComponentPicker
                        components={components}
                        selected={values.componentIds}
                        onChange={(componentIds) => set({ componentIds })}
                    />
                    <Text
                        label={t("maintenance.details")}
                        hint={t("incident.markdown")}
                        error={errors.body}
                        value={values.body}
                        rows={3}
                        maxLength={2000}
                        onChange={(body) => set({ body })}
                    />
                    <NotifyChoice checked={values.notify} onChange={(notify) => set({ notify })} />
                </>
            )}
        </FormDialog>
    );
}
