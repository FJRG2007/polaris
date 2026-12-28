"use client";

/**
 * This server's public IP address (lib/public-ip-access.ts): who it answers to,
 * the access links that open it in another browser or app, and whether it stays
 * open once Polaris has a domain.
 *
 * The policy is a draft saved with one button, so a half-written rule never
 * reaches the edge; the access links act at once. A new one is made in a dialog
 * and shown there a single time, because only its id is kept.
 */

import { useState } from "react";
import { Plus } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { PageSection } from "@/components/page-section";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import type { PublicIpAccessView } from "@/lib/public-ip-access";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ClientRulesEditor } from "@/components/client-rules-editor";
import { AccessRulesEditor, type AccessRulesValue } from "@/components/access-rules-editor";
import {
    Button,
    CopyButton,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    settingType,
    Skeleton,
    Switch,
    useOptimisticToggle,
    useResetOnOpen,
    removingRow
} from "@polaris/ui";
import {
    ACCESS_LINK_LIFETIMES,
    DEFAULT_PUBLIC_IP_POLICY,
    PUBLIC_IP_MODES,
    publicIpPolicySchema,
    type PublicIpMode,
    type PublicIpPolicy
} from "@/lib/public-ip-policy";
import {
    createAccessLinkAction,
    revokeAccessLinkAction,
    setPublicIpKeptAction,
    setPublicIpPolicyAction
} from "./actions";

type Lifetime = (typeof ACCESS_LINK_LIFETIMES)[number];

/** Same policy, ignoring the order of list entries, which carries no meaning. */
function samePolicy(a: PublicIpPolicy, b: PublicIpPolicy): boolean {
    if (a.mode !== b.mode) return false;
    if (a.mode !== "rules") return true;
    const key = (policy: PublicIpPolicy) =>
        Object.entries(policy.rules)
            .map(([name, list]) => `${name}=${[...list].sort().join(" ")}`)
            .join(";");
    return key(a) === key(b);
}

export function PublicIpAccessCard({
    view,
    onSaved
}: {
    /** Null while the panel's read is on its way, or from a copy kept before this setting existed. */
    view: PublicIpAccessView | null | undefined;
    onSaved: (next: PublicIpAccessView) => void;
}) {
    const t = useTranslations("admin");
    const [error, setError] = useState("");
    const [keep, toggle] = useOptimisticToggle(
        view?.keep ?? false,
        async (next) => {
            setError("");
            const result = await runAction(() => setPublicIpKeptAction(next), setError);
            if (!result || result.error) return result ?? { error: true };
            if (!result.view) return { ok: false };
            onSaved(result.view);
            return null;
        },
        { onRefused: setError }
    );
    const domain = view?.domain ?? "";
    const saved = view?.policy ?? DEFAULT_PUBLIC_IP_POLICY;

    return (
        <PageSection
            id="public-ip"
            title={t("domains.publicIp.title")}
            description={t("domains.publicIp.description")}
            actions={
                <Switch
                    checked={keep || saved.mode !== "link"}
                    disabled={!view || !view.hasDomain || saved.mode !== "link"}
                    onChange={toggle}
                    aria-label={t("domains.publicIp.toggle")}
                />
            }
        >
            {!view ? (
                <Skeleton className="h-4 w-64" />
            ) : (
                <div className={cn(settingType.body, "flex min-w-0 flex-col gap-5")}>
                    <p className={cn(settingType.hint, "break-words")}>
                        {!view.hasDomain
                            ? t("domains.publicIp.noDomain")
                            : keep || saved.mode !== "link"
                              ? t("domains.publicIp.kept", { domain })
                              : t("domains.publicIp.closed", { domain })}
                    </p>
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    {/* Keyed by what is saved, so a save from elsewhere resets the draft. */}
                    <PolicyEditor key={JSON.stringify(saved)} saved={saved} onSaved={onSaved} />
                    <AccessLinks view={view} onSaved={onSaved} />
                </div>
            )}
        </PageSection>
    );
}

function PolicyEditor({
    saved,
    onSaved
}: {
    saved: PublicIpPolicy;
    onSaved: (next: PublicIpAccessView) => void;
}) {
    const t = useTranslations("admin");
    const [draft, setDraft] = useState<PublicIpPolicy>(saved);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const valid = publicIpPolicySchema.safeParse(draft).success;
    const dirty = !samePolicy(draft, saved);
    const rules = draft.rules;
    const network: AccessRulesValue = {
        groupIds: [],
        allowedCidrs: rules.allowedCidrs,
        allowedCountries: rules.allowedCountries,
        allowedContinents: rules.allowedContinents
    };

    async function save() {
        if (!dirty || !valid || saving) return;
        setSaving(true);
        setError("");
        const result = await runAction(() => setPublicIpPolicyAction(draft), setError);
        setSaving(false);
        if (result?.error) setError(result.error);
        else if (result?.view) onSaved(result.view);
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div
                role="radiogroup"
                aria-label={t("domains.publicIp.modes.label")}
                className="flex min-w-0 flex-col gap-2"
            >
                <span className={cn(settingType.small, "text-muted-foreground")}>
                    {t("domains.publicIp.modes.label")}
                </span>
                {PUBLIC_IP_MODES.map((mode: PublicIpMode) => (
                    <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={draft.mode === mode}
                        onClick={() => setDraft({ ...draft, mode })}
                        className={cn(
                            "flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-start transition-colors",
                            draft.mode === mode
                                ? "border-primary bg-primary/10"
                                : "border-border hover:bg-muted"
                        )}
                    >
                        <span className={cn(settingType.title, "font-medium")}>
                            {t(`domains.publicIp.modes.${mode}.name`)}
                        </span>
                        <span className={cn(settingType.hint, "min-w-0 break-words")}>
                            {t(`domains.publicIp.modes.${mode}.hint`)}
                        </span>
                    </button>
                ))}
            </div>
            {draft.mode === "open" ? (
                <p
                    role="note"
                    className={cn(
                        settingType.small,
                        "rounded-lg border border-warning-edge bg-warning-soft px-3 py-2 break-words text-warning-ink"
                    )}
                >
                    {t("domains.publicIp.openWarning")}
                </p>
            ) : null}
            {draft.mode === "rules" ? (
                <div className="flex min-w-0 flex-col gap-3">
                    <span className={cn(settingType.small, "text-muted-foreground")}>
                        {t("domains.publicIp.rules.title")}
                    </span>
                    <AccessRulesEditor
                        value={network}
                        groups={[]}
                        showGroups={false}
                        onChange={(next) =>
                            setDraft({
                                ...draft,
                                rules: {
                                    ...rules,
                                    allowedCidrs: next.allowedCidrs,
                                    allowedCountries: next.allowedCountries,
                                    allowedContinents: next.allowedContinents
                                }
                            })
                        }
                    />
                    <ClientRulesEditor
                        value={{
                            allowedUserAgents: rules.allowedUserAgents,
                            deniedUserAgents: rules.deniedUserAgents
                        }}
                        onChange={(next) => setDraft({ ...draft, rules: { ...rules, ...next } })}
                    />
                    {!valid ? (
                        <p className={cn(settingType.hint, "break-words")}>
                            {t("domains.publicIp.rules.needOne")}
                        </p>
                    ) : null}
                </div>
            ) : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
                <Button
                    type="button"
                    size="sm"
                    disabled={!dirty || !valid || saving}
                    onClick={() => void save()}
                >
                    {t("domains.publicIp.save")}
                </Button>
            </div>
        </div>
    );
}

function AccessLinks({
    view,
    onSaved
}: {
    view: PublicIpAccessView;
    onSaved: (next: PublicIpAccessView) => void;
}) {
    const t = useTranslations("admin");
    const [confirm, confirmDialog] = useConfirm();
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const [label, setLabel] = useState("");
    const [hours, setHours] = useState<Lifetime>(24);
    const [created, setCreated] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    const [formError, setFormError] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const links = view.links ?? [];
    const now = Date.now();

    async function create() {
        if (busy) return;
        setBusy(true);
        setFormError("");
        const result = await runAction(
            () => createAccessLinkAction({ label: label.trim(), hours }),
            setFormError
        );
        setBusy(false);
        if (result?.error) setFormError(result.error);
        if (result?.url) setCreated(result.url);
        if (result?.view) onSaved(result.view);
    }

    // A new dialog starts empty, and the link the last one showed is gone.
    useResetOnOpen(open, () => {
        setLabel("");
        setHours(24);
        setCreated(null);
        setFormError("");
    });

    function changeOpen(next: boolean) {
        if (!busy) setOpen(next);
    }

    async function revoke(id: string) {
        await confirm({
            title: t("domains.publicIp.links.revokeTitle"),
            description: t("domains.publicIp.links.revokeBody"),
            confirmLabel: t("domains.publicIp.links.revoke"),
            pendingLabel: t("domains.publicIp.links.revoke"),
            danger: true,
            run: async () => {
                setError("");
                setLeavingId(id);
                const result = await runAction(() => revokeAccessLinkAction(id), setError);
                if (result?.error) setError(result.error);
                else if (result?.view) onSaved(result.view);
                setLeavingId(null);
            }
        });
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {confirmDialog}
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 grow basis-60 flex-col gap-0.5">
                    <span className={cn(settingType.title, "font-medium")}>
                        {t("domains.publicIp.links.title")}
                    </span>
                    <p className={cn(settingType.hint, "break-words")}>
                        {t("domains.publicIp.links.hint")}
                    </p>
                    {view.hasDomain && !view.keep && (view.policy?.mode ?? "link") === "link" ? (
                        <p className={cn(settingType.hint, "break-words")}>
                            {t("domains.publicIp.links.closed")}
                        </p>
                    ) : null}
                </div>
                <Button type="button" size="sm" onClick={() => changeOpen(true)}>
                    <Plus className="size-4 shrink-0" />
                    {t("domains.publicIp.links.create")}
                </Button>
            </div>
            <Dialog open={open} onOpenChange={changeOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("domains.publicIp.links.create")}</DialogTitle>
                        <DialogDescription>{t("domains.publicIp.links.hint")}</DialogDescription>
                    </DialogHeader>
                    {created ? (
                        <div className="flex min-w-0 flex-col gap-3">
                            <div
                                role="status"
                                className="flex min-w-0 flex-col gap-1 rounded-lg border border-border px-3 py-2"
                            >
                                <p className={cn(settingType.hint, "break-words")}>
                                    {t("domains.publicIp.links.created")}
                                </p>
                                <div className="flex min-w-0 items-center gap-2">
                                    <code
                                        className={cn(
                                            settingType.small,
                                            "min-w-0 truncate font-mono"
                                        )}
                                        title={created}
                                    >
                                        {created}
                                    </code>
                                    <CopyButton
                                        value={created}
                                        label={t("domains.publicIp.links.copy")}
                                    />
                                </div>
                            </div>
                            <div className="flex flex-wrap justify-end gap-2">
                                <Button type="button" onClick={() => changeOpen(false)}>
                                    {t("domains.publicIp.links.done")}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <form
                            className="flex min-w-0 flex-col gap-3"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void create();
                            }}
                        >
                            <label className="flex min-w-0 flex-col gap-1">
                                <span className={cn(settingType.small, "text-muted-foreground")}>
                                    {t("domains.publicIp.links.label")}
                                </span>
                                <Input
                                    autoFocus
                                    value={label}
                                    maxLength={60}
                                    placeholder={t("domains.publicIp.links.labelPlaceholder")}
                                    onChange={(event) => setLabel(event.target.value)}
                                />
                            </label>
                            <div className="flex min-w-0 flex-col gap-1">
                                <span className={cn(settingType.small, "text-muted-foreground")}>
                                    {t("domains.publicIp.links.lifetime")}
                                </span>
                                <SegmentedControl<`${Lifetime}`>
                                    size="sm"
                                    aria-label={t("domains.publicIp.links.lifetime")}
                                    value={`${hours}`}
                                    onValueChange={(next) => setHours(Number(next) as Lifetime)}
                                    options={ACCESS_LINK_LIFETIMES.map((value) => ({
                                        value: `${value}` as `${Lifetime}`,
                                        label: t(`domains.publicIp.links.lifetimes.h${value}`)
                                    }))}
                                />
                            </div>
                            {formError ? (
                                <p role="alert" className={settingType.error}>
                                    {formError}
                                </p>
                            ) : null}
                            <div className="flex flex-wrap justify-end gap-2">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => changeOpen(false)}
                                >
                                    {t("domains.answers.cancel")}
                                </Button>
                                <Button type="submit" disabled={busy} aria-busy={busy}>
                                    {t("domains.publicIp.links.create")}
                                </Button>
                            </div>
                        </form>
                    )}
                </DialogContent>
            </Dialog>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {links.length === 0 ? (
                <p className={settingType.hint}>{t("domains.publicIp.links.empty")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {links.map((link) => {
                        const status = link.revoked
                            ? "revoked"
                            : Date.parse(link.expiresAt) <= now
                              ? "expired"
                              : "active";
                        return (
                            <li
                                key={link.id}
                                inert={leavingId === link.id || undefined}
                                className={cn(
                                    "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2",
                                    leavingId === link.id && removingRow
                                )}
                            >
                                <div className="flex min-w-0 grow basis-40 flex-col">
                                    <span
                                        className={cn(settingType.body, "truncate")}
                                        title={link.label || undefined}
                                    >
                                        {link.label || t("domains.publicIp.links.untitled")}
                                    </span>
                                    <span
                                        className={cn(
                                            settingType.small,
                                            "flex flex-wrap gap-x-2 text-muted-foreground"
                                        )}
                                    >
                                        <span>{t(`domains.publicIp.links.status.${status}`)}</span>
                                        <RelativeTime iso={link.createdAt} />
                                    </span>
                                </div>
                                {!link.revoked ? (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => void revoke(link.id)}
                                    >
                                        {t("domains.publicIp.links.revoke")}
                                    </Button>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
