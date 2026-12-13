"use client";

/**
 * Compose an announcement and see what was sent.
 *
 * The form validates against the same schema the action parses with, counts
 * who it reaches as the audience changes, and previews the text with the
 * placeholders filled in the way a reader in this browser's language and time
 * zone will see them. The history below lists what went out with its reach and
 * reads, and carries edit (while it has not started), duplicate, end and retract.
 */

import type { Locale } from "@polaris/core";
import Link from "next/link";
import { Copy, ExternalLink, MessageSquarePlus, Pencil, Square, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Checkbox,
    cn,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select,
    settingType,
    useToast,
    useResetOnOpen
} from "@polaris/ui";
import { useLiveRead } from "@/components/use-live-resource";
import type { HistoryRow } from "@/lib/announcements/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DirectoryPicker, type PickedPerson } from "@/components/directory-picker";
import { fillPlaceholders, formatDuration } from "@/lib/announcements/placeholders";
import { RichTextEditor } from "@/components/rich-text/rich-text-editor";
import { AnnouncementMarkdown } from "@/components/announcements/announcement-markdown";
import {
    BODY_MAX,
    composeSchema,
    DEFAULT_LEAD_MINUTES,
    DETAILS_MAX,
    HISTORY_PAGE,
    NOBODY,
    normalizeCompose,
    UPDATE_MAX,
    SEVERITIES,
    TEMPLATES,
    type ComposeInput,
    type TemplateId
} from "@/lib/announcements/schema";
import {
    addAnnouncementUpdateAction,
    composeOfAction,
    countAudienceAction,
    endAnnouncementAction,
    findRecipientsAction,
    historyAction,
    retractAnnouncementAction,
    saveAnnouncementAction
} from "./actions";

type Named = { id: string; name: string };
type Texts = Record<string, { title: string; body: string }>;

const LEAD_CHOICES = [0, 1, 2, 6, 12, 24, 48, 72, 168];

function blank(templates: Texts): ComposeInput {
    return {
        kind: "announcement",
        template: "generic",
        // The generic template's body is a prompt, not a message: it is shown as
        // the field's placeholder, so an untouched form never sends it.
        localized: false,
        severity: "info",
        title: templates.generic?.title ?? "",
        body: "",
        details: "",
        linkUrl: null,
        linkLabel: null,
        audience: { ...NOBODY, everyone: true },
        sendNotice: true,
        showBanner: true,
        startsAt: null,
        endsAt: null,
        windowStart: null,
        windowEnd: null,
        leadMinutes: DEFAULT_LEAD_MINUTES,
        affected: [],
        notifySteps: true
    };
}

/** `datetime-local` speaks the browser's own zone without one; the form keeps ISO. */
function toLocalInput(iso: string | null): string {
    if (!iso) return "";
    const date = new Date(iso);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function Chips({
    items,
    picked,
    onToggle,
    label
}: {
    items: Named[];
    picked: readonly string[];
    onToggle: (id: string) => void;
    label: string;
}) {
    if (items.length === 0) return null;
    return (
        <div className="flex flex-col gap-1">
            <span className={cn(settingType.hint, "font-medium")}>{label}</span>
            <div className="flex flex-wrap gap-1.5">
                {items.map((item) => {
                    const on = picked.includes(item.id);
                    return (
                        <button
                            key={item.id}
                            type="button"
                            aria-pressed={on}
                            onClick={() => onToggle(item.id)}
                            title={item.name}
                            className={
                                on
                                    ? cn(
                                          settingType.small,
                                          "max-w-56 truncate rounded-full border border-primary bg-primary/10 px-2.5 py-0.5 font-medium"
                                      )
                                    : cn(
                                          settingType.small,
                                          "max-w-56 truncate rounded-full border px-2.5 py-0.5 text-muted-foreground hover:bg-muted"
                                      )
                            }
                        >
                            {item.name}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export function AnnouncementsView({
    locale,
    templates,
    roles,
    groups,
    orgs
}: {
    locale: Locale;
    templates: Texts;
    roles: Named[];
    groups: Named[];
    orgs: Named[];
}) {
    const t = useTranslations("announcements");
    const toast = useToast();
    const [form, setForm] = useState<ComposeInput>(() => blank(templates));
    const [editing, setEditing] = useState<string | null>(null);
    const [people, setPeople] = useState<readonly PickedPerson[]>([]);
    const [affectedText, setAffectedText] = useState("");
    const [tried, setTried] = useState(false);
    const [serverError, setServerError] = useState<string | null>(null);
    const [reach, setReach] = useState<number | null>(null);
    const [pending, startTransition] = useTransition();
    const [retracting, setRetracting] = useState<HistoryRow | null>(null);
    const [updating, setUpdating] = useState<HistoryRow | null>(null);
    const [updateText, setUpdateText] = useState("");
    const [updateError, setUpdateError] = useState<string | null>(null);
    useResetOnOpen(updating !== null, () => {
        setUpdateText("");
        setUpdateError(null);
    });

    const loadHistory = useCallback(() => historyAction(), []);
    const { data: latest, refresh: refreshLatest } = useLiveRead<HistoryRow[]>({
        load: loadHistory,
        cacheKey: "admin-announcements",
        intervalMs: 60_000
    });
    // Older pages, read on request after the newest one the live read keeps fresh.
    const [older, setOlder] = useState<readonly HistoryRow[]>([]);
    const [olderDone, setOlderDone] = useState(false);
    const [loadingOlder, setLoadingOlder] = useState(false);
    const history = useMemo(() => {
        if (latest == null) return null;
        const seen = new Set(latest.map((row) => row.id));
        return [...latest, ...older.filter((row) => !seen.has(row.id))];
    }, [latest, older]);
    const hasOlder =
        latest != null && (older.length === 0 ? latest.length >= HISTORY_PAGE : !olderDone);

    const showOlder = () => {
        const last = history?.[history.length - 1];
        if (!last) return;
        setLoadingOlder(true);
        void historyAction({ after: last.id, take: HISTORY_PAGE })
            .then((rows) => {
                setOlder((current) => [...current, ...rows]);
                setOlderDone(rows.length < HISTORY_PAGE);
            })
            .catch(() => toast.show({ title: t("admin.errors.failed") }))
            .finally(() => setLoadingOlder(false));
    };

    // Re-read what is listed, the older pages included, after something changed.
    const refresh = () => {
        refreshLatest();
        if (older.length === 0 || !history) return;
        void historyAction({ take: Math.min(history.length + 1, 1000) })
            .then((rows) => setOlder(rows))
            .catch(() => null);
    };

    const input = useMemo<ComposeInput>(
        () =>
            normalizeCompose({
                ...form,
                audience: { ...form.audience, userIds: people.map((person) => person.id) },
                affected: affectedText.split(",")
            }),
        [form, people, affectedText]
    );
    const check = composeSchema.safeParse(input);
    const issue = check.success ? null : check.error.issues[0];
    const issueKey = issue
        ? ((["audience", "delivery", "window", "order", "link"] as const).find(
              (one) => one === issue.message
          ) ?? (issue.path[0] === "title" ? "title" : "invalid"))
        : null;

    // The live count: asked a moment after the audience stops changing.
    const audienceKey = JSON.stringify(input.audience);
    useEffect(() => {
        setReach(null);
        const timer = window.setTimeout(() => {
            void countAudienceAction(JSON.parse(audienceKey)).then((answer) =>
                setReach(answer.count)
            );
        }, 300);
        return () => window.clearTimeout(timer);
    }, [audienceKey]);

    const set = <K extends keyof ComposeInput>(key: K, value: ComposeInput[K]) =>
        setForm((current) => {
            const next = { ...current, [key]: value };
            if (key === "title" || key === "body") {
                const own = templates[next.template];
                next.localized =
                    own !== undefined && next.title === own.title && next.body === own.body;
            }
            return next;
        });

    const pickTemplate = (id: TemplateId) =>
        setForm((current) => ({
            ...current,
            template: id,
            localized: id !== "generic",
            title: templates[id]?.title ?? "",
            body: id === "generic" ? "" : (templates[id]?.body ?? "")
        }));

    const pickKind = (kind: ComposeInput["kind"]) => {
        setForm((current) => ({
            ...current,
            kind,
            severity: kind === "maintenance" ? "warning" : current.severity
        }));
        pickTemplate(kind === "maintenance" ? "maintenanceScheduled" : "generic");
    };

    const toggle = (field: "roleIds" | "groupIds" | "orgIds", id: string) =>
        setForm((current) => {
            const list = current.audience[field];
            const next = list.includes(id) ? list.filter((one) => one !== id) : [...list, id];
            return { ...current, audience: { ...current.audience, [field]: next } };
        });

    const reset = () => {
        setForm(blank(templates));
        setPeople([]);
        setAffectedText("");
        setEditing(null);
        setTried(false);
        setServerError(null);
    };

    const load = (id: string, asEdit: boolean) =>
        startTransition(async () => {
            const result = await composeOfAction(id);
            if (!result.ok) {
                toast.show({ title: result.error });
                return;
            }
            setForm(asEdit ? result.input : { ...result.input, startsAt: null, endsAt: null });
            setAffectedText(result.input.affected.join(", "));
            setPeople(result.people);
            setEditing(asEdit ? id : null);
            setTried(false);
            setServerError(null);
            window.scrollTo({ top: 0, behavior: "smooth" });
        });

    const submit = () => {
        setTried(true);
        if (!check.success) return;
        startTransition(async () => {
            const result = await saveAnnouncementAction(editing, check.data);
            if (!result.ok) {
                setServerError(result.error);
                return;
            }
            toast.show({ title: editing ? t("admin.history.saved") : t("admin.history.sent") });
            reset();
            refresh();
        });
    };

    const end = (row: HistoryRow) =>
        startTransition(async () => {
            const result = await endAnnouncementAction(row.id);
            toast.show({
                title: result.ok
                    ? result.outcome === "cancelled"
                        ? t("admin.history.cancelled")
                        : t("admin.history.ended")
                    : result.error
            });
            refresh();
        });

    const retract = (row: HistoryRow) =>
        startTransition(async () => {
            const result = await retractAnnouncementAction(row.id);
            toast.show({ title: result.ok ? t("admin.history.retracted") : result.error });
            setRetracting(null);
            refresh();
        });

    const addUpdate = (row: HistoryRow) =>
        startTransition(async () => {
            const result = await addAnnouncementUpdateAction({ id: row.id, body: updateText });
            if (!result.ok) {
                setUpdateError(result.error);
                return;
            }
            toast.show({ title: t("admin.history.updated") });
            setUpdating(null);
            setUpdateText("");
        });

    // Preview: this browser's language and zone, which is what one reader sees.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const when = new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: zone
    });
    const start = input.kind === "maintenance" ? input.windowStart : input.startsAt;
    const stop = input.kind === "maintenance" ? input.windowEnd : input.endsAt;
    const values = {
        start: when.format(start ? new Date(start) : new Date()),
        end: stop ? when.format(new Date(stop)) : t("vars.noEnd"),
        duration:
            start && stop
                ? formatDuration(Date.parse(stop) - Date.parse(start), locale)
                : t("vars.noEnd"),
        affected:
            input.affected.length > 0
                ? new Intl.ListFormat(locale, { type: "conjunction" }).format(input.affected)
                : t("vars.everything")
    };
    const scheduled =
        (input.kind === "announcement" &&
            input.startsAt !== null &&
            Date.parse(input.startsAt) > Date.now()) ||
        input.kind === "maintenance";
    const fieldError = (field: string) =>
        tried && issue && issue.path[0] === field ? t(`admin.errors.${issueKey!}`) : null;

    return (
        <div className="flex flex-col gap-6">
            <Card>
                <CardBody className="flex flex-col gap-4">
                    {editing ? (
                        <p className={cn(settingType.body, "font-medium")}>
                            {t("admin.compose.editTitle")}
                        </p>
                    ) : null}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("admin.compose.kind")}
                            </span>
                            <Select
                                value={form.kind}
                                onValueChange={(value) => pickKind(value as ComposeInput["kind"])}
                                aria-label={t("admin.compose.kind")}
                                options={[
                                    {
                                        value: "announcement",
                                        label: t("admin.compose.kindAnnouncement")
                                    },
                                    {
                                        value: "maintenance",
                                        label: t("admin.compose.kindMaintenance")
                                    }
                                ]}
                            />
                        </label>
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("admin.compose.template")}
                            </span>
                            <Select
                                value={form.template}
                                onValueChange={(value) => pickTemplate(value as TemplateId)}
                                aria-label={t("admin.compose.template")}
                                options={TEMPLATES.map((id) => ({
                                    value: id,
                                    label: t(`admin.template.${id}`)
                                }))}
                            />
                        </label>
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("admin.compose.severity")}
                            </span>
                            <Select
                                value={form.severity}
                                onValueChange={(value) =>
                                    set("severity", value as ComposeInput["severity"])
                                }
                                aria-label={t("admin.compose.severity")}
                                options={SEVERITIES.map((id) => ({
                                    value: id,
                                    label: t(`admin.severity.${id}`)
                                }))}
                            />
                        </label>
                    </div>

                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("admin.compose.titleLabel")} *
                        </span>
                        <Input
                            value={form.title}
                            maxLength={120}
                            onChange={(event) => set("title", event.target.value)}
                            aria-invalid={fieldError("title") ? true : undefined}
                        />
                    </label>
                    <div className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("admin.compose.bodyLabel")}
                        </span>
                        <RichTextEditor
                            value={form.body}
                            bordered
                            ariaLabel={t("admin.compose.bodyLabel")}
                            invalid={form.body.length > BODY_MAX}
                            placeholder={
                                form.template === "generic" ? templates.generic?.body : undefined
                            }
                            onChange={(body) => set("body", body)}
                        />
                        <span
                            className={
                                form.body.length > BODY_MAX ? settingType.error : settingType.hint
                            }
                        >
                            {form.body.length > BODY_MAX
                                ? t("admin.compose.detailsTooLong", {
                                      count: form.body.length,
                                      max: BODY_MAX
                                  })
                                : t("admin.compose.bodyHint")}
                        </span>
                        <span className={settingType.hint}>
                            {form.localized
                                ? t("admin.compose.translated")
                                : t("admin.compose.edited")}
                        </span>
                    </div>
                    <div className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("admin.compose.detailsLabel")}
                        </span>
                        <RichTextEditor
                            value={form.details}
                            placeholder={t("admin.compose.detailsPlaceholder")}
                            onChange={(details) => set("details", details)}
                        />
                        <span
                            className={
                                form.details.length > DETAILS_MAX
                                    ? settingType.error
                                    : settingType.hint
                            }
                        >
                            {form.details.length > DETAILS_MAX
                                ? t("admin.compose.detailsTooLong", {
                                      count: form.details.length,
                                      max: DETAILS_MAX
                                  })
                                : t("admin.compose.detailsHint")}
                        </span>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("admin.compose.linkUrl")}
                            </span>
                            <Input
                                value={form.linkUrl ?? ""}
                                placeholder="/drive"
                                onChange={(event) => set("linkUrl", event.target.value)}
                                aria-invalid={fieldError("linkUrl") ? true : undefined}
                            />
                            <span className={settingType.hint}>
                                {fieldError("linkUrl") ?? t("admin.compose.linkHint")}
                            </span>
                        </label>
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("admin.compose.linkLabel")}
                            </span>
                            <Input
                                value={form.linkLabel ?? ""}
                                maxLength={40}
                                onChange={(event) => set("linkLabel", event.target.value)}
                            />
                        </label>
                    </div>

                    {form.kind === "maintenance" ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                                <span className={cn(settingType.hint, "font-medium")}>
                                    {t("admin.compose.windowStart")} *
                                </span>
                                <Input
                                    type="datetime-local"
                                    value={toLocalInput(form.windowStart)}
                                    onChange={(event) =>
                                        set("windowStart", fromLocalInput(event.target.value))
                                    }
                                    aria-invalid={fieldError("windowStart") ? true : undefined}
                                />
                            </label>
                            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                                <span className={cn(settingType.hint, "font-medium")}>
                                    {t("admin.compose.windowEnd")} *
                                </span>
                                <Input
                                    type="datetime-local"
                                    value={toLocalInput(form.windowEnd)}
                                    onChange={(event) =>
                                        set("windowEnd", fromLocalInput(event.target.value))
                                    }
                                    aria-invalid={fieldError("windowEnd") ? true : undefined}
                                />
                            </label>
                            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                                <span className={cn(settingType.hint, "font-medium")}>
                                    {t("admin.compose.lead")}
                                </span>
                                <Select
                                    value={String((form.leadMinutes ?? DEFAULT_LEAD_MINUTES) / 60)}
                                    onValueChange={(value) =>
                                        set("leadMinutes", Number(value) * 60)
                                    }
                                    aria-label={t("admin.compose.lead")}
                                    options={LEAD_CHOICES.map((hours) => ({
                                        value: String(hours),
                                        label: t("admin.compose.leadHours", { count: hours })
                                    }))}
                                />
                            </label>
                            <label
                                className={cn(
                                    settingType.body,
                                    "flex min-w-0 flex-col gap-1 sm:col-span-2"
                                )}
                            >
                                <span className={cn(settingType.hint, "font-medium")}>
                                    {t("admin.compose.affected")}
                                </span>
                                <Input
                                    value={affectedText}
                                    onChange={(event) => setAffectedText(event.target.value)}
                                />
                                <span className={settingType.hint}>
                                    {t("admin.compose.affectedHint")}
                                </span>
                            </label>
                            <label
                                className={cn(
                                    settingType.body,
                                    "flex items-center gap-2 self-center"
                                )}
                            >
                                <Checkbox
                                    checked={form.notifySteps}
                                    onChange={(event) => set("notifySteps", event.target.checked)}
                                />
                                {t("admin.compose.notifySteps")}
                            </label>
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                                <span className={cn(settingType.hint, "font-medium")}>
                                    {t("admin.compose.startsAt")}
                                </span>
                                <Input
                                    type="datetime-local"
                                    value={toLocalInput(form.startsAt)}
                                    onChange={(event) =>
                                        set("startsAt", fromLocalInput(event.target.value))
                                    }
                                />
                                <span className={settingType.hint}>
                                    {t("admin.compose.startsNow")}
                                </span>
                            </label>
                            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                                <span className={cn(settingType.hint, "font-medium")}>
                                    {t("admin.compose.endsAt")}
                                </span>
                                <Input
                                    type="datetime-local"
                                    value={toLocalInput(form.endsAt)}
                                    onChange={(event) =>
                                        set("endsAt", fromLocalInput(event.target.value))
                                    }
                                    aria-invalid={fieldError("endsAt") ? true : undefined}
                                />
                                <span className={settingType.hint}>
                                    {fieldError("endsAt") ?? t("admin.compose.noEnd")}
                                </span>
                            </label>
                        </div>
                    )}

                    <fieldset className="flex flex-col gap-3">
                        <legend className={cn(settingType.body, "mb-1 font-medium")}>
                            {t("admin.compose.audience")}
                        </legend>
                        <label className={cn(settingType.body, "flex items-center gap-2")}>
                            <Checkbox
                                checked={form.audience.everyone}
                                onChange={(event) =>
                                    setForm((current) => ({
                                        ...current,
                                        audience: {
                                            ...current.audience,
                                            everyone: event.target.checked
                                        }
                                    }))
                                }
                            />
                            {t("admin.compose.everyone")}
                        </label>
                        {form.audience.everyone ? null : (
                            <>
                                <Chips
                                    items={roles}
                                    picked={form.audience.roleIds}
                                    onToggle={(id) => toggle("roleIds", id)}
                                    label={t("admin.compose.roles")}
                                />
                                <Chips
                                    items={groups}
                                    picked={form.audience.groupIds}
                                    onToggle={(id) => toggle("groupIds", id)}
                                    label={t("admin.compose.groups")}
                                />
                                <Chips
                                    items={orgs}
                                    picked={form.audience.orgIds}
                                    onToggle={(id) => toggle("orgIds", id)}
                                    label={t("admin.compose.orgs")}
                                />
                                <DirectoryPicker
                                    mode="multiple"
                                    picked={people}
                                    onChange={setPeople}
                                    label={t("admin.compose.peopleLabel")}
                                    search={(query) => findRecipientsAction(query)}
                                />
                            </>
                        )}
                        <p className={cn(settingType.body, "font-medium")} aria-live="polite">
                            {reach === null
                                ? t("admin.compose.counting")
                                : t("admin.compose.reaches", { count: reach })}
                        </p>
                        {fieldError("audience") ? (
                            <p className={settingType.error}>{fieldError("audience")}</p>
                        ) : null}
                    </fieldset>

                    <fieldset className="flex flex-col gap-2">
                        <legend className={cn(settingType.body, "mb-1 font-medium")}>
                            {t("admin.compose.delivery")}
                        </legend>
                        <label className={cn(settingType.body, "flex items-start gap-2")}>
                            <Checkbox
                                checked={form.sendNotice}
                                onChange={(event) => set("sendNotice", event.target.checked)}
                            />
                            <span className="min-w-0">
                                {t("admin.compose.sendNotice")}
                                <span className={cn(settingType.hint, "block")}>
                                    {t("admin.compose.sendNoticeHint")}
                                </span>
                            </span>
                        </label>
                        <label className={cn(settingType.body, "flex items-start gap-2")}>
                            <Checkbox
                                checked={form.showBanner}
                                onChange={(event) => set("showBanner", event.target.checked)}
                            />
                            <span className="min-w-0">
                                {t("admin.compose.showBanner")}
                                <span className={cn(settingType.hint, "block")}>
                                    {t("admin.compose.showBannerHint")}
                                </span>
                            </span>
                        </label>
                        {fieldError("showBanner") ? (
                            <p className={settingType.error}>{fieldError("showBanner")}</p>
                        ) : null}
                    </fieldset>

                    <div className="flex flex-col gap-1 rounded-lg border border-dashed p-3">
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("admin.compose.preview")}
                        </span>
                        <p className={cn(settingType.body, "break-words font-medium")}>
                            {fillPlaceholders(input.title, values) || "-"}
                        </p>
                        <AnnouncementMarkdown
                            source={fillPlaceholders(input.body, values)}
                            className={settingType.small}
                        />
                        <span className={settingType.hint}>{t("admin.compose.previewHint")}</span>
                    </div>

                    {tried &&
                    issueKey &&
                    !["audience", "showBanner", "linkUrl", "endsAt"].includes(
                        String(issue?.path[0])
                    ) ? (
                        <p className={settingType.error}>{t(`admin.errors.${issueKey}`)}</p>
                    ) : null}
                    {serverError ? <p className={settingType.error}>{serverError}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        {editing ? (
                            <Button variant="ghost" onClick={reset} disabled={pending}>
                                {t("admin.compose.cancel")}
                            </Button>
                        ) : null}
                        <Button onClick={submit} disabled={pending} aria-disabled={!check.success}>
                            {editing
                                ? t("admin.compose.save")
                                : scheduled
                                  ? t("admin.compose.schedule")
                                  : t("admin.compose.send")}
                        </Button>
                    </div>
                </CardBody>
            </Card>

            <section className="flex flex-col gap-2">
                <h2 className="text-base font-semibold">{t("admin.history.title")}</h2>
                {history == null ? (
                    <div className="flex flex-col gap-2" aria-hidden>
                        {[0, 1, 2].map((one) => (
                            <div key={one} className="h-16 animate-pulse rounded-lg bg-muted" />
                        ))}
                    </div>
                ) : history.length === 0 ? (
                    <EmptyState
                        title={t("admin.history.empty")}
                        description={t("admin.history.emptyHint")}
                    />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {history.map((row) => {
                            const picks =
                                row.audience.roleIds.length +
                                row.audience.groupIds.length +
                                row.audience.orgIds.length +
                                row.audience.userIds.length;
                            const active = !["ended", "retracted"].includes(row.phase);
                            const start = row.windowStart ?? row.startsAt;
                            return (
                                <li
                                    key={row.id}
                                    className="flex flex-wrap items-start gap-3 px-3 py-2.5"
                                >
                                    <div className="min-w-0 grow basis-64">
                                        <p
                                            className={cn(settingType.body, "truncate font-medium")}
                                            title={row.title}
                                        >
                                            {row.title}
                                        </p>
                                        <div
                                            className={cn(
                                                settingType.hint,
                                                "mt-1 flex flex-wrap items-center gap-1.5"
                                            )}
                                        >
                                            <Badge variant="neutral">
                                                {t(`admin.phase.${row.phase}`)}
                                            </Badge>
                                            <Badge variant="neutral">
                                                {t(`admin.severity.${row.severity as "info"}`)}
                                            </Badge>
                                            <span>
                                                {new Date(start).toLocaleString(locale, {
                                                    dateStyle: "medium",
                                                    timeStyle: "short"
                                                })}
                                            </span>
                                            <span>
                                                {row.audience.everyone
                                                    ? t("admin.history.audienceEveryone")
                                                    : t("admin.history.audiencePicked", {
                                                          count: picks
                                                      })}
                                            </span>
                                            <span>
                                                {t("admin.history.reach", { count: row.reach })}
                                            </span>
                                            {row.sendNotice ? (
                                                <span>
                                                    {t("admin.history.read", { count: row.read })}
                                                </span>
                                            ) : null}
                                            {row.showBanner ? (
                                                <span>
                                                    {t("admin.history.dismissed", {
                                                        count: row.dismissed
                                                    })}
                                                </span>
                                            ) : null}
                                        </div>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1">
                                        <Button
                                            asChild
                                            size="icon"
                                            variant="ghost"
                                            aria-label={t("admin.history.viewDetails")}
                                            title={t("admin.history.viewDetails")}
                                        >
                                            <Link href={`/announcements/${row.id}`}>
                                                <ExternalLink className="size-4" aria-hidden />
                                            </Link>
                                        </Button>
                                        {row.phase !== "retracted" ? (
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                onClick={() => {
                                                    setUpdateText("");
                                                    setUpdateError(null);
                                                    setUpdating(row);
                                                }}
                                                aria-label={t("admin.history.addUpdate")}
                                                title={t("admin.history.addUpdate")}
                                            >
                                                <MessageSquarePlus className="size-4" aria-hidden />
                                            </Button>
                                        ) : null}
                                        {row.editable ? (
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                onClick={() => load(row.id, true)}
                                                aria-label={t("admin.history.edit")}
                                                title={t("admin.history.edit")}
                                            >
                                                <Pencil className="size-4" aria-hidden />
                                            </Button>
                                        ) : null}
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            onClick={() => load(row.id, false)}
                                            aria-label={t("admin.history.duplicate")}
                                            title={t("admin.history.duplicate")}
                                        >
                                            <Copy className="size-4" aria-hidden />
                                        </Button>
                                        {active ? (
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                onClick={() => end(row)}
                                                disabled={pending}
                                                aria-label={
                                                    row.kind === "maintenance" &&
                                                    ["scheduled", "upcoming"].includes(row.phase)
                                                        ? t("admin.history.cancelMaintenance")
                                                        : t("admin.history.end")
                                                }
                                                title={
                                                    row.kind === "maintenance" &&
                                                    ["scheduled", "upcoming"].includes(row.phase)
                                                        ? t("admin.history.cancelMaintenance")
                                                        : t("admin.history.end")
                                                }
                                            >
                                                <Square className="size-4" aria-hidden />
                                            </Button>
                                        ) : null}
                                        {row.phase !== "retracted" ? (
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                onClick={() => setRetracting(row)}
                                                aria-label={t("admin.history.retract")}
                                                title={t("admin.history.retract")}
                                            >
                                                <Undo2 className="size-4" aria-hidden />
                                            </Button>
                                        ) : null}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {hasOlder ? (
                    <Button
                        variant="ghost"
                        className="self-center"
                        onClick={showOlder}
                        disabled={loadingOlder}
                    >
                        {t("admin.history.older")}
                    </Button>
                ) : null}
            </section>
            <Dialog
                open={updating !== null}
                onOpenChange={(open) => (open ? null : setUpdating(null))}
            >
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{t("admin.history.updateTitle")}</DialogTitle>
                        <DialogDescription>{t("admin.history.updateBody")}</DialogDescription>
                    </DialogHeader>
                    <RichTextEditor
                        value={updateText}
                        bordered
                        autoFocus
                        ariaLabel={t("admin.history.updateTitle")}
                        invalid={updateError !== null || updateText.length > UPDATE_MAX}
                        placeholder={t("admin.history.updatePlaceholder")}
                        className="min-h-[7rem]"
                        onChange={(text) => {
                            setUpdateText(text);
                            setUpdateError(null);
                        }}
                    />
                    {updateError ? <p className={settingType.error}>{updateError}</p> : null}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setUpdating(null)}>
                            {t("admin.compose.cancel")}
                        </Button>
                        <Button
                            onClick={() => (updating ? addUpdate(updating) : undefined)}
                            disabled={
                                pending ||
                                updateText.trim().length === 0 ||
                                updateText.length > UPDATE_MAX
                            }
                        >
                            {t("admin.history.updateConfirm")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <ConfirmDeleteDialog
                open={retracting !== null}
                onOpenChange={(open) => (open ? null : setRetracting(null))}
                name={retracting?.title ?? ""}
                kind={t("admin.title")}
                title={t("admin.history.retractTitle")}
                description={t("admin.history.retractBody")}
                confirmLabel={t("admin.history.retractConfirm")}
                onConfirm={() => (retracting ? retract(retracting) : undefined)}
            />
        </div>
    );
}
