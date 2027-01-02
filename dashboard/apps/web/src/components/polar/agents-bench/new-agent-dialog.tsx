"use client";

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { AgentAvatar, AVATAR_ICONS } from "./avatar";
import { ALWAYS_ON_URL, announceChange, request } from "./api";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AVATARS, STARTING_POINTS, type Avatar } from "@/lib/polar/always-on/shared";
import {
    AGENT_DESCRIPTION_MAX,
    AGENT_INSTRUCTIONS_MAX,
    AGENT_NAME_MAX
} from "@/lib/polar/agents/shared";

const EMPTY = { name: "", description: "", instructions: "", avatar: "bot" as Avatar, web: true };

/** A new agent: it opens empty, and a starting point fills it in. */
export function NewAgentDialog({
    open,
    onOpenChange,
    onCreated,
    switchable = [],
    initial
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreated: (id: string, name: string) => void;
    /** Saved agents that can simply be switched on. */
    switchable?: { id: string; name: string }[];
    /** Filled in for the person to read and change before creating. */
    initial?: { name: string; description: string; instructions: string };
}) {
    const t = useTranslations("polar");
    const [form, setForm] = useState({ ...EMPTY, ...initial });
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        if (!open) return;
        setForm({ ...EMPTY, ...initial });
        setError(null);
        // Read when it opens: a caller's object is new on every draw.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);
    const ready = form.name.trim() !== "" && form.instructions.trim() !== "";
    const create = async () => {
        if (!ready || saving) return;
        setSaving(true);
        const result = await request<{ id: string }>(ALWAYS_ON_URL, "POST", form);
        setSaving(false);
        if (!result.data) return setError(result.error ?? "failed");
        announceChange();
        onOpenChange(false);
        onCreated(result.data.id, form.name.trim());
    };
    const switchOn = async (id: string, name: string) => {
        const result = await request(`${ALWAYS_ON_URL}/${encodeURIComponent(id)}`, "PATCH", {
            alwaysOn: true
        });
        if (result.error) return setError(result.error);
        announceChange();
        onOpenChange(false);
        onCreated(id, name);
    };
    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto overscroll-contain">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("alwaysOn.new.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("alwaysOn.new.hint")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="mb-1 flex flex-wrap gap-1.5">
                    {STARTING_POINTS.map((start) => (
                        <ui.Button
                            key={start.id}
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                setForm({
                                    ...form,
                                    avatar: start.avatar,
                                    name: t(`alwaysOn.starts.${start.id}.name`),
                                    description: t(`alwaysOn.starts.${start.id}.description`),
                                    instructions: t(`alwaysOn.starts.${start.id}.instructions`)
                                })
                            }
                        >
                            <AgentAvatar
                                avatar={start.avatar}
                                engine="polar"
                                className="size-4 bg-transparent"
                            />
                            {t(`alwaysOn.starts.${start.id}.name`)}
                        </ui.Button>
                    ))}
                </div>
                {switchable.length > 0 ? (
                    <div className="flex flex-col gap-1">
                        <p className="text-sm font-medium">{t("alwaysOn.new.existing")}</p>
                        <ul className="max-h-32 overflow-y-auto overscroll-contain rounded-md border border-border p-1">
                            {switchable.map((each) => (
                                <li key={each.id}>
                                    <button
                                        type="button"
                                        title={each.name}
                                        onClick={() => void switchOn(each.id, each.name)}
                                        className="block w-full truncate rounded px-2 py-1.5 text-start text-sm hover:bg-foreground/[0.06]"
                                    >
                                        {each.name}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void create();
                    }}
                >
                    <label className="flex flex-col gap-1 text-sm font-medium">
                        {t("alwaysOn.fields.name")} *
                        <ui.Input
                            value={form.name}
                            maxLength={AGENT_NAME_MAX}
                            onChange={(event) => setForm({ ...form, name: event.target.value })}
                        />
                    </label>
                    <div
                        role="radiogroup"
                        aria-label={t("alwaysOn.fields.avatar")}
                        className="flex flex-wrap gap-1"
                    >
                        {AVATARS.map((avatar) => {
                            const Icon = AVATAR_ICONS[avatar];
                            return (
                                <button
                                    key={avatar}
                                    type="button"
                                    role="radio"
                                    aria-checked={form.avatar === avatar}
                                    aria-label={t(`alwaysOn.avatars.${avatar}`)}
                                    onClick={() => setForm({ ...form, avatar })}
                                    className={ui.cn(
                                        "inline-flex size-9 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                        form.avatar === avatar &&
                                            "border-primary bg-primary/10 text-primary"
                                    )}
                                >
                                    <Icon className="size-4" />
                                </button>
                            );
                        })}
                    </div>
                    <label className="flex flex-col gap-1 text-sm font-medium">
                        {t("alwaysOn.fields.description")}
                        <ui.Input
                            value={form.description}
                            maxLength={AGENT_DESCRIPTION_MAX}
                            onChange={(event) =>
                                setForm({ ...form, description: event.target.value })
                            }
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-sm font-medium">
                        {t("alwaysOn.fields.instructions")} *
                        <ui.Textarea
                            rows={6}
                            value={form.instructions}
                            maxLength={AGENT_INSTRUCTIONS_MAX}
                            onChange={(event) =>
                                setForm({ ...form, instructions: event.target.value })
                            }
                        />
                    </label>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {t(`alwaysOn.errors.${errorKey(error)}`)}
                        </p>
                    ) : null}
                    <ui.DialogFooter>
                        <ui.Button
                            type="button"
                            variant="ghost"
                            onClick={() => onOpenChange(false)}
                        >
                            {t("alwaysOn.cancel")}
                        </ui.Button>
                        <ui.Button type="submit" aria-disabled={!ready} disabled={saving}>
                            {t("alwaysOn.new.create")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

export const ERRORS = [
    "invalid",
    "duplicate",
    "limit",
    "forbidden",
    "not_found",
    "repo",
    "event",
    "schedule",
    "paused",
    "full",
    "secret",
    "offline",
    "gone",
    "task",
    "engine",
    "given",
    "failed"
] as const;

/** A refusal the server names, else the plain "it did not work". */
export function errorKey(error: string): (typeof ERRORS)[number] {
    return (ERRORS as readonly string[]).includes(error)
        ? (error as (typeof ERRORS)[number])
        : "failed";
}
