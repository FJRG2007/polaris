"use client";

/**
 * One routing form: its questions, the rules that send an answer to a booking
 * page (tried in order, the first that matches wins), and where an answer no
 * rule matches goes. Checked against the server's schema as it is typed; Save
 * is offered only when something differs from what was loaded.
 */

import Link from "next/link";
import { useCalendarT } from "../i18n";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FieldRow, GroupHeading } from "../ui";
import { hostUi } from "@polaris/app-host/client";
import { ArrowLeft, Plus, X } from "lucide-react";
import { QuestionsEditor } from "./questions-editor";
import { useBookingPages, useLinkBase } from "./reads";
import { StatusNote, useIssueText } from "../public/kit";
import { LISTED_KINDS } from "../../lib/scheduling-schemas";
import { forgetRoutingForms, routingUrl } from "./routing-forms-view";
import { routingFormAction, saveRoutingFormAction } from "../../actions/routing";
import { routingFormInputSchema, type RoutingFormInput } from "../../lib/routing-model";
import {
    Button,
    CopyButton,
    FloatingSaveBar,
    Input,
    Select,
    Skeleton,
    Switch,
    Textarea,
    isDirty
} from "@polaris/ui";

type Draft = Omit<RoutingFormInput, "slug"> & { slug: string };

const EMPTY: Draft = {
    title: "",
    slug: "",
    description: "",
    questions: [],
    routes: [],
    fallbackPageId: null,
    fallbackMessage: "",
    askContact: true,
    enabled: true
};

function inputOf(draft: Draft): unknown {
    const { slug, ...rest } = draft;
    return slug.trim() ? { ...rest, slug } : rest;
}

export function RoutingFormEditor({ formId }: { formId: string | null }) {
    const t = useCalendarT();
    const router = useRouter();
    const issueText = useIssueText();
    const base = useLinkBase();
    const pages = useBookingPages();
    const [baseline, setBaseline] = useState<Draft | null>(formId ? null : EMPTY);
    const [draft, setDraft] = useState<Draft | null>(formId ? null : EMPTY);
    const [attempted, setAttempted] = useState(false);
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        if (!formId) return;
        let live = true;
        void routingFormAction(formId)
            .then((answer) => {
                if (!live) return;
                if (!answer.ok) return setProblem(answer.error);
                const { id: _id, updatedAt: _updated, ...rest } = answer.form;
                const loaded: Draft = {
                    ...rest,
                    questions: rest.questions.map((question) => ({ ...question, options: [...question.options] })),
                    routes: rest.routes.map((route) => ({ ...route }))
                };
                setBaseline(loaded);
                setDraft(loaded);
            })
            .catch(() => live && setProblem(t("errors.generic")));
        return () => {
            live = false;
        };
        // `t` is stable for a page.
    }, [formId]);

    if (!draft || !baseline) {
        return problem ? (
            <StatusNote tone="danger">{problem}</StatusNote>
        ) : (
            <div className="flex flex-col gap-3" aria-busy>
                <Skeleton className="h-32 w-full" />
                <Skeleton className="h-48 w-full" />
            </div>
        );
    }

    const parsed = routingFormInputSchema.safeParse(inputOf(draft));
    const valid = parsed.success;
    const dirty = isDirty(baseline, draft);
    const errorOf = (field: string) => {
        if (!attempted || parsed.success) return null;
        const found = parsed.error.issues.filter((issue) => issue.path[0] === field);
        return found.length > 0 ? issueText(found) : null;
    };
    const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
        setDraft((current) => (current ? { ...current, [key]: value } : current));
    const own = (pages.data ?? []).filter((page) => !page.shared);
    const pageOptions = own.map((page) => ({ value: page.id, label: page.title }));
    const questionOptions = draft.questions
        .filter((question) => question.label)
        .map((question) => ({ value: question.id, label: question.label }));

    async function save() {
        if (saving || !draft) return;
        if (!valid) {
            setAttempted(true);
            return;
        }
        setSaving(true);
        setProblem(null);
        const answer = await hostUi.runAction.runAction(
            () => saveRoutingFormAction(formId, inputOf(draft)),
            setProblem
        );
        setSaving(false);
        if (!answer) return;
        if (!answer.ok) return setProblem(answer.error);
        forgetRoutingForms();
        if (!formId) {
            router.push(`/calendar/routing/${answer.form.id}`);
            return;
        }
        const { id: _id, updatedAt: _updated, ...rest } = answer.form;
        const saved: Draft = { ...rest, questions: [...rest.questions], routes: [...rest.routes] };
        setBaseline(saved);
        setDraft(saved);
        setAttempted(false);
    }

    return (
        <form
            className="flex flex-col gap-4 pb-24"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}
            noValidate
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href="/calendar/routing" className="flex items-center gap-1 text-muted-foreground hover:text-foreground">
                    <ArrowLeft className="size-4 shrink-0" />
                    {t("routing.backToForms")}
                </Link>
                {formId && base && baseline.slug ? (
                    <CopyButton value={routingUrl(base, baseline.slug)} label={t("routing.copyLink")} />
                ) : null}
            </div>
            {problem ? <StatusNote tone="danger">{problem}</StatusNote> : null}

            <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                <GroupHeading>{t("routing.sectionAbout")}</GroupHeading>
                <FieldRow label={`${t("routing.title")} *`} htmlFor="rf-title" error={errorOf("title")}>
                    <Input
                        id="rf-title"
                        value={draft.title}
                        onChange={(event) => set("title", event.target.value)}
                        maxLength={120}
                        aria-required
                    />
                </FieldRow>
                <FieldRow label={t("routing.description")} htmlFor="rf-description">
                    <Textarea
                        id="rf-description"
                        value={draft.description}
                        onChange={(event) => set("description", event.target.value)}
                        rows={2}
                        maxLength={2000}
                    />
                </FieldRow>
                <label className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 flex-col">
                        <span>{t("routing.askContact")}</span>
                        <span className="text-xs text-foreground-subtle">{t("routing.askContactHint")}</span>
                    </span>
                    <Switch
                        checked={draft.askContact}
                        onChange={(value) => set("askContact", value)}
                        aria-label={t("routing.askContact")}
                    />
                </label>
                <label className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 flex-col">
                        <span>{t("routing.enabled")}</span>
                        <span className="text-xs text-foreground-subtle">{t("routing.enabledHint")}</span>
                    </span>
                    <Switch
                        checked={draft.enabled}
                        onChange={(value) => set("enabled", value)}
                        aria-label={t("routing.enabled")}
                    />
                </label>
            </section>

            <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                <GroupHeading>{t("routing.sectionQuestions")}</GroupHeading>
                <QuestionsEditor
                    value={draft.questions}
                    onChange={(questions) => set("questions", questions)}
                    error={errorOf("questions")}
                />
            </section>

            <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                <GroupHeading>{t("routing.sectionRoutes")}</GroupHeading>
                <p className="text-xs text-foreground-subtle">{t("routing.routesHint")}</p>
                {own.length === 0 && pages.data ? (
                    <StatusNote tone="warning">{t("routing.noPages")}</StatusNote>
                ) : null}
                {draft.routes.map((route, index) => {
                    const question = draft.questions.find((entry) => entry.id === route.questionId);
                    const listed = question && LISTED_KINDS.includes(question.kind);
                    const update = (patch: Partial<typeof route>) =>
                        set(
                            "routes",
                            draft.routes.map((entry, at) => (at === index ? { ...entry, ...patch } : entry))
                        );
                    return (
                        <div
                            key={index}
                            className="grid grid-cols-1 items-end gap-2 rounded-md border border-border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
                        >
                            <FieldRow label={t("routing.ifQuestion")} htmlFor={`rf-q-${index}`}>
                                <Select
                                    id={`rf-q-${index}`}
                                    value={route.questionId}
                                    onValueChange={(questionId) => update({ questionId, value: "" })}
                                    options={questionOptions}
                                    placeholder={t("booking.pickOne")}
                                    aria-label={t("routing.ifQuestion")}
                                    className="w-full"
                                />
                            </FieldRow>
                            <FieldRow label={t("routing.isAnswer")} htmlFor={`rf-v-${index}`}>
                                {listed ? (
                                    <Select
                                        id={`rf-v-${index}`}
                                        value={route.value}
                                        onValueChange={(value) => update({ value })}
                                        options={question.options.map((option) => ({ value: option, label: option }))}
                                        placeholder={t("booking.pickOne")}
                                        aria-label={t("routing.isAnswer")}
                                        className="w-full"
                                    />
                                ) : (
                                    <Input
                                        id={`rf-v-${index}`}
                                        value={route.value}
                                        onChange={(event) => update({ value: event.target.value })}
                                        maxLength={200}
                                    />
                                )}
                            </FieldRow>
                            <FieldRow label={t("routing.goTo")} htmlFor={`rf-p-${index}`}>
                                <Select
                                    id={`rf-p-${index}`}
                                    value={route.pageId}
                                    onValueChange={(pageId) => update({ pageId })}
                                    options={pageOptions}
                                    placeholder={t("booking.pickOne")}
                                    aria-label={t("routing.goTo")}
                                    className="w-full"
                                />
                            </FieldRow>
                            <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                onClick={() => set("routes", draft.routes.filter((_, at) => at !== index))}
                                aria-label={t("routing.removeRoute")}
                                title={t("routing.removeRoute")}
                            >
                                <X />
                            </Button>
                        </div>
                    );
                })}
                {errorOf("routes") ? <span className="text-xs text-danger">{errorOf("routes")}</span> : null}
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-fit"
                    disabled={draft.routes.length >= 30 || questionOptions.length === 0 || own.length === 0}
                    onClick={() =>
                        set("routes", [
                            ...draft.routes,
                            { questionId: questionOptions[0]?.value ?? "", value: "", pageId: own[0]?.id ?? "" }
                        ])
                    }
                >
                    <Plus />
                    {t("routing.addRoute")}
                </Button>
            </section>

            <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                <GroupHeading>{t("routing.sectionFallback")}</GroupHeading>
                <FieldRow label={t("routing.fallbackPage")} htmlFor="rf-fallback">
                    <Select
                        id="rf-fallback"
                        value={draft.fallbackPageId ?? ""}
                        onValueChange={(value) => set("fallbackPageId", value || null)}
                        options={[{ value: "", label: t("routing.fallbackNone") }, ...pageOptions]}
                        aria-label={t("routing.fallbackPage")}
                        className="w-full sm:w-72"
                    />
                </FieldRow>
                <FieldRow
                    label={t("routing.fallbackMessage")}
                    htmlFor="rf-fallback-message"
                    error={errorOf("fallbackMessage")}
                >
                    <Textarea
                        id="rf-fallback-message"
                        value={draft.fallbackMessage}
                        onChange={(event) => set("fallbackMessage", event.target.value)}
                        rows={2}
                        maxLength={1000}
                    />
                </FieldRow>
                <p className="text-xs text-foreground-subtle">{t("routing.fallbackHint")}</p>
            </section>

            <FloatingSaveBar
                status={attempted && !valid ? <span className="text-danger">{t("bookingPage.fixFirst")}</span> : null}
            >
                {dirty ? (
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                            setDraft(baseline);
                            setAttempted(false);
                        }}
                    >
                        {t("bookingPage.discard")}
                    </Button>
                ) : null}
                <Button type="submit" disabled={saving || (!dirty && formId !== null)} aria-disabled={!valid || undefined}>
                    {saving ? t("bookingPage.saving") : formId ? t("bookingPage.save") : t("routing.create")}
                </Button>
            </FloatingSaveBar>
        </form>
    );
}
