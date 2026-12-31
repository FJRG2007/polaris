"use client";

/** Starting a new automation: blank, from a template, or by asking Polar. */

import * as core from "@polaris/core";
import { findApp } from "@/lib/apps/catalog";
import { useRouter } from "next/navigation";
import { PolarAssist } from "./polar-assist";
import { useCachedAction } from "./shared";
import { SavedTemplates } from "./transfer-dialogs";
import { filterGallery, galleryCards } from "./gallery";
import { useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AlertRuleDialog } from "./alert-rule-dialog";
import { createAutomationAction, creatableShelvesAction } from "./actions";
import { BellRing, Plus, Puzzle, Rocket, Siren, Wifi, type LucideIcon } from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton
} from "@polaris/ui";

const TEMPLATE_ICONS: Record<core.BuiltInTemplate, LucideIcon> = {
    internetBack: Wifi,
    deployFailed: Rocket,
    forwardAlerts: Siren
};

/**
 * Where a new automation starts: blank (named later by its first trigger) or
 * from a template whose apps are here. Somebody who can also add to an
 * organization picks where it belongs.
 */
export function CreateDialog({
    onClose,
    onUseTemplate
}: {
    onClose: () => void;
    /** A saved template was picked: its file is imported. */
    onUseTemplate: (text: string) => void;
}) {
    const t = useTranslations("automations");
    const router = useRouter();
    const [orgId, setOrgId] = useState<string>("personal");
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const shelves = useCachedAction("polaris.automations.shelves", creatableShelvesAction);
    const loaded = shelves.data?.ok ? shelves.data : null;
    // A cached answer from before templates existed has none; one from before app templates has no words for them.
    const appTemplates = new Map((loaded?.appTemplates ?? []).map((card) => [card.key, card]));
    const templates = (loaded?.templates ?? []).filter(
        (template) => appTemplates.has(template) || Object.hasOwn(TEMPLATE_ICONS, template)
    );
    const templateWords = (template: core.AutomationTemplate) => {
        const own = appTemplates.get(template);
        if (own) return { name: own.name, description: own.description };
        const key = template as core.BuiltInTemplate;
        return { name: t(`templates.${key}.name`), description: t(`templates.${key}.description`) };
    };
    // One gallery: Polaris's own, the installed apps' and the ones an app opens in its own screens.
    const cards = galleryCards({
        builtIn: templates
            .filter((template) => !appTemplates.has(template))
            .map((key) => ({ key, app: null, ...templateWords(key) })),
        appTemplates: templates
            .filter((template) => appTemplates.has(template))
            .map((key) => ({ key, app: appTemplates.get(key)!.app, ...templateWords(key) })),
        linked: loaded?.linkedTemplates ?? []
    });
    const [term, setTerm] = useState("");
    const [alerting, setAlerting] = useState(false);
    const shown = filterGallery(cards, term, (app) => findApp(app)?.name);

    const create = (template?: core.AutomationTemplate) =>
        start(async () => {
            setError(null);
            const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
            const answer = await createAutomationAction(
                {
                    name: template ? templateWords(template).name : t("create.untitled"),
                    description: "",
                    orgId: orgId === "personal" ? null : orgId,
                    template
                },
                zone
            );
            if (!answer.ok) return setError(answer.error);
            router.push(`/automations/${answer.id}`);
        });

    const options = [
        { value: "personal", label: t("create.personal") },
        ...(loaded?.orgs ?? []).map((org) => ({ value: org.id, label: org.name }))
    ];

    if (alerting)
        return (
            <AlertRuleDialog
                orgId={orgId === "personal" ? null : orgId}
                onClose={onClose}
                onBack={() => setAlerting(false)}
            />
        );

    return (
        <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
            <DialogContent className="max-h-[90dvh] max-w-lg space-y-4 overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("create.title")}</DialogTitle>
                    <DialogDescription>{t("create.hint")}</DialogDescription>
                </DialogHeader>
                {options.length > 1 ? (
                    <label className="block space-y-1 text-sm">
                        <span>{t("create.shelf")}</span>
                        <Select
                            value={orgId}
                            onValueChange={setOrgId}
                            options={options}
                            aria-label={t("create.shelf")}
                        />
                    </label>
                ) : null}
                <PolarAssist
                    expanded
                    target={{
                        kind: "create",
                        orgId: orgId === "personal" ? null : orgId,
                        orgName: options.find((option) => option.value === orgId)?.label
                    }}
                    disabled={pending}
                    onSent={onClose}
                />
                <ul className="space-y-1" aria-busy={pending}>
                    <StartOption
                        icon={<Plus aria-hidden="true" />}
                        label={t("create.blank")}
                        description={t("create.blankHint")}
                        disabled={pending}
                        onPick={() => create()}
                    />
                    <StartOption
                        icon={<BellRing aria-hidden="true" />}
                        label={t("alert.new")}
                        description={t("alert.newHint")}
                        disabled={pending}
                        onPick={() => setAlerting(true)}
                    />
                </ul>
                {(loaded && cards.length === 0) ||
                (!shelves.data && shelves.error !== null) ? null : (
                    <section className="space-y-2">
                        <h3 className="text-xs font-semibold uppercase text-muted-foreground">
                            {t("create.templates")}
                        </h3>
                        {cards.length > 4 ? (
                            <Input
                                type="search"
                                value={term}
                                aria-label={t("create.searchTemplates")}
                                placeholder={t("create.searchTemplates")}
                                onChange={(event) => setTerm(event.target.value)}
                            />
                        ) : null}
                        {!shelves.data ? (
                            <div className="space-y-1" aria-hidden="true">
                                <Skeleton className="h-12 w-full" />
                                <Skeleton className="h-12 w-full" />
                            </div>
                        ) : shown.length === 0 ? (
                            <p className="py-3 text-center text-sm text-muted-foreground">
                                {t("create.noTemplates", { term: term.trim() })}
                            </p>
                        ) : (
                            <ul className="space-y-1">
                                {shown.map((card) => {
                                    // An app's template wears the app's own icon, from its manifest.
                                    const Icon =
                                        (card.app
                                            ? findApp(card.app)?.icon
                                            : TEMPLATE_ICONS[card.key as core.BuiltInTemplate]) ??
                                        Puzzle;
                                    return (
                                        <StartOption
                                            key={card.key}
                                            icon={<Icon aria-hidden="true" />}
                                            label={card.name}
                                            description={card.description}
                                            disabled={pending}
                                            onPick={() =>
                                                card.href
                                                    ? router.push(card.href)
                                                    : create(card.key)
                                            }
                                        />
                                    );
                                })}
                            </ul>
                        )}
                    </section>
                )}
                <SavedTemplates onUse={onUseTemplate} />
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("create.cancel")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** One way to start: an icon, its name and a line on what it does. */
function StartOption({
    icon,
    label,
    description,
    disabled,
    onPick
}: {
    icon: ReactNode;
    label: string;
    description: string;
    disabled: boolean;
    onPick: () => void;
}) {
    return (
        <li>
            <button
                type="button"
                disabled={disabled}
                onClick={onPick}
                className="flex w-full min-w-0 items-start gap-3 rounded-md border border-border px-3 py-2 text-start hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
                    {icon}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium [overflow-wrap:anywhere]">{label}</span>
                    <span className="text-xs text-muted-foreground">{description}</span>
                </span>
            </button>
        </li>
    );
}
