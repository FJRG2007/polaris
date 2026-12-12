"use client";

/**
 * A space's moderation rules in a channel's settings (docs/chat-e2ee-moderation.md).
 *
 * Everybody in the space sees that rules exist, who signed them, and each
 * rule's name and action - the transparency Discord's AutoMod gives with its
 * notices. Whoever runs the space edits them here; saving signs the record
 * with this browser's account key, and every member's device checks that
 * signature before applying a rule. Word lists and patterns are shown only in
 * the editor, so a rule against slurs does not print them for everybody.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { useEffect, useState } from "react";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Switch,
    Textarea
} from "@polaris/ui";
import * as rules from "@/lib/chat/space-moderation-rules";
import type { ChatChannelView } from "@/lib/chat/chat-service";
import type { ServedPolicy } from "@/lib/chat/space-moderation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    loadSpaceModeration,
    publishSpaceModeration,
    useModerationContext
} from "@/lib/chat/space-moderation-client";

/** A rule as the editor holds it: its list as one line per value. */
interface DraftRule {
    readonly id: string;
    readonly name: string;
    readonly kind: rules.ModerationKind;
    readonly values: string;
    readonly action: rules.ModerationAction;
}

const lines = (text: string) =>
    text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

function toDraft(rule: rules.ModerationRule): DraftRule {
    const { match } = rule;
    const values =
        match.kind === "words"
            ? match.words.join("\n")
            : match.kind === "regex"
              ? match.pattern
              : match.kind === "links"
                ? match.hosts.join("\n")
                : match.extensions.join("\n");
    return { id: rule.id, name: rule.name, kind: match.kind, values, action: rule.action };
}

/** The rule a draft becomes, or the reason it cannot. */
export function fromDraft(
    draft: DraftRule
): { rule: rules.ModerationRule } | { problem: "invalidRule" | "unsafePattern" } {
    const match: rules.ModerationMatch =
        draft.kind === "words"
            ? { kind: "words", words: lines(draft.values) }
            : draft.kind === "regex"
              ? { kind: "regex", pattern: draft.values.trim() }
              : draft.kind === "links"
                ? { kind: "links", hosts: lines(draft.values) }
                : { kind: "files", extensions: lines(draft.values) };
    if (match.kind === "regex" && match.pattern && !rules.safePattern(match.pattern))
        return { problem: "unsafePattern" };
    const parsed = rules.ruleSchema.safeParse({
        id: draft.id,
        name: draft.name,
        match,
        action: draft.action
    });
    return parsed.success ? { rule: parsed.data } : { problem: "invalidRule" };
}

const newId = () => randomUuid().replace(/-/g, "").slice(0, 16);

export function SpaceModerationSetting({ channel }: { channel: ChatChannelView }) {
    const t = useTranslations("chat");
    const [served, setServed] = useState<ServedPolicy | null>(null);
    const [policy, setPolicy] = useState<rules.ModerationPolicy | null>(null);
    const [loaded, setLoaded] = useState(false);
    const [open, setOpen] = useState(false);
    const spaceId = channel.spaceId;
    const admin = channel.mayManageSpaceDefault;

    const reload = async () => {
        if (!spaceId) return;
        const answer = await loadSpaceModeration(spaceId);
        setServed(answer.served);
        setPolicy(answer.policy);
        setLoaded(true);
    };
    useEffect(() => {
        void reload();
    }, [spaceId]);

    if (!spaceId) return null;
    const count = policy?.enabled ? policy.rules.length : 0;
    const summary = !loaded
        ? null
        : !policy || !policy.rules.length
          ? t("spaceModeration.none")
          : policy.enabled
            ? t("spaceModeration.active", { count })
            : t("spaceModeration.off");

    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-start justify-between gap-3">
                <span className="flex min-w-0 flex-col">
                    <span className="text-sm font-medium">{t("spaceModeration.title")}</span>
                    <span className="text-xs text-muted-foreground">
                        {admin ? t("spaceModeration.hintAdmin") : t("spaceModeration.hintMember")}
                    </span>
                    {summary ? (
                        <span className="mt-1 text-xs">{summary}</span>
                    ) : (
                        <span className="mt-1 h-4 w-40 animate-pulse rounded bg-muted" />
                    )}
                    {served?.signerName && policy?.rules.length ? (
                        <span
                            className="truncate text-xs text-muted-foreground"
                            title={served.signerName}
                        >
                            {t("spaceModeration.signedBy", { name: served.signerName })}
                        </span>
                    ) : null}
                </span>
                {admin || (policy?.rules.length ?? 0) > 0 ? (
                    <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        disabled={!loaded}
                        onClick={() => setOpen(true)}
                    >
                        {admin ? t("spaceModeration.edit") : t("spaceModeration.view")}
                    </Button>
                ) : null}
            </div>
            {open && admin ? (
                <RulesEditor
                    spaceId={spaceId}
                    policy={policy}
                    onClose={(saved) => {
                        setOpen(false);
                        if (saved) void reload();
                    }}
                />
            ) : null}
            {open && !admin ? <RulesList policy={policy} onClose={() => setOpen(false)} /> : null}
        </div>
    );
}

/** What a member reads: each rule's name and action, not its list. */
function RulesList({
    policy,
    onClose
}: {
    policy: rules.ModerationPolicy | null;
    onClose: () => void;
}) {
    const t = useTranslations("chat");
    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("spaceModeration.title")}</DialogTitle>
                    <DialogDescription>{t("spaceModeration.dialogDescription")}</DialogDescription>
                </DialogHeader>
                <ul className="flex flex-col gap-2">
                    {(policy?.rules ?? []).map((rule) => (
                        <li
                            key={rule.id}
                            className="flex min-w-0 items-baseline justify-between gap-3 text-sm"
                        >
                            <span className="min-w-0 truncate" title={rule.name}>
                                {rule.name}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                                {t(`spaceModeration.actions.${rule.action}`)}
                            </span>
                        </li>
                    ))}
                </ul>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {t("spaceModeration.close")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function RulesEditor({
    spaceId,
    policy,
    onClose
}: {
    spaceId: string;
    policy: rules.ModerationPolicy | null;
    onClose: (saved: boolean) => void;
}) {
    const t = useTranslations("chat");
    const [enabled, setEnabled] = useState(policy?.enabled ?? true);
    const [drafts, setDrafts] = useState<DraftRule[]>(() => (policy?.rules ?? []).map(toDraft));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const change = (id: string, patch: Partial<DraftRule>) =>
        setDrafts((was) => was.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)));
    const built = drafts.map(fromDraft);
    const problem = built.find((entry) => "problem" in entry);
    const dirty =
        enabled !== (policy?.enabled ?? true) ||
        JSON.stringify(built.map((entry) => ("rule" in entry ? entry.rule : null))) !==
            JSON.stringify(policy?.rules ?? []);

    const save = async () => {
        if (problem || busy) return;
        setBusy(true);
        setError("");
        const list = built.flatMap((entry) => ("rule" in entry ? [entry.rule] : []));
        const result = await publishSpaceModeration(
            spaceId,
            policy?.version ?? 0,
            enabled,
            list
        ).catch(() => ({
            error: t("errors.moderationRulesRefused")
        }));
        setBusy(false);
        if ("unsigned" in result && result.unsigned) return setError(t("spaceModeration.unsigned"));
        if (result.error) return setError(result.error);
        onClose(true);
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !busy && onClose(false)}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("spaceModeration.title")}</DialogTitle>
                    <DialogDescription>{t("spaceModeration.hintAdmin")}</DialogDescription>
                </DialogHeader>
                <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto overscroll-contain">
                    <label className="flex items-center justify-between gap-3">
                        <span className="text-sm font-medium">{t("spaceModeration.enabled")}</span>
                        <Switch
                            checked={enabled}
                            onChange={setEnabled}
                            aria-label={t("spaceModeration.enabled")}
                        />
                    </label>
                    {drafts.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("spaceModeration.noRules")}
                        </p>
                    ) : null}
                    {drafts.map((draft, index) => {
                        const entry = built[index];
                        const issue = entry && "problem" in entry ? entry.problem : null;
                        return (
                            <fieldset
                                key={draft.id}
                                className="flex flex-col gap-2 rounded-md border border-border p-3"
                            >
                                <div className="flex flex-wrap items-center gap-2">
                                    <Input
                                        className="min-w-0 flex-1"
                                        value={draft.name}
                                        maxLength={rules.LIMITS.name}
                                        placeholder={t("spaceModeration.ruleName")}
                                        aria-label={t("spaceModeration.ruleName")}
                                        aria-invalid={
                                            issue === "invalidRule" && !draft.name.trim()
                                                ? true
                                                : undefined
                                        }
                                        onChange={(event) =>
                                            change(draft.id, { name: event.target.value })
                                        }
                                    />
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() =>
                                            setDrafts((was) => was.filter((d) => d.id !== draft.id))
                                        }
                                    >
                                        {t("spaceModeration.removeRule")}
                                    </Button>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <Select
                                        className="h-8 w-full sm:w-40"
                                        aria-label={t("spaceModeration.kind")}
                                        value={draft.kind}
                                        options={rules.MODERATION_KINDS.map((kind) => ({
                                            value: kind,
                                            label: t(`spaceModeration.kinds.${kind}`)
                                        }))}
                                        onValueChange={(next) =>
                                            change(draft.id, { kind: next as rules.ModerationKind })
                                        }
                                    />
                                    <Select
                                        className="h-8 w-full sm:w-56"
                                        aria-label={t("spaceModeration.action")}
                                        value={draft.action}
                                        options={rules.MODERATION_ACTIONS.map((action) => ({
                                            value: action,
                                            label: t(`spaceModeration.actions.${action}`)
                                        }))}
                                        onValueChange={(next) =>
                                            change(draft.id, {
                                                action: next as rules.ModerationAction
                                            })
                                        }
                                    />
                                </div>
                                {draft.kind === "regex" ? (
                                    <Input
                                        value={draft.values}
                                        maxLength={rules.LIMITS.pattern}
                                        aria-label={t("spaceModeration.values.regex")}
                                        aria-invalid={issue ? true : undefined}
                                        className="font-mono"
                                        onChange={(event) =>
                                            change(draft.id, { values: event.target.value })
                                        }
                                    />
                                ) : (
                                    <Textarea
                                        rows={3}
                                        value={draft.values}
                                        aria-label={t(`spaceModeration.values.${draft.kind}`)}
                                        aria-invalid={
                                            issue && draft.kind !== "links" ? true : undefined
                                        }
                                        onChange={(event) =>
                                            change(draft.id, { values: event.target.value })
                                        }
                                    />
                                )}
                                <span
                                    className={cn(
                                        "text-xs",
                                        issue ? "text-danger" : "text-muted-foreground"
                                    )}
                                >
                                    {issue
                                        ? t(`spaceModeration.${issue}`)
                                        : t(`spaceModeration.values.${draft.kind}`)}
                                </span>
                            </fieldset>
                        );
                    })}
                    {drafts.length < rules.LIMITS.rules ? (
                        <Button
                            variant="outline"
                            size="sm"
                            className="self-start"
                            onClick={() =>
                                setDrafts((was) => [
                                    ...was,
                                    {
                                        id: newId(),
                                        name: "",
                                        kind: "words",
                                        values: "",
                                        action: "blur"
                                    }
                                ])
                            }
                        >
                            {t("spaceModeration.addRule")}
                        </Button>
                    ) : null}
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" disabled={busy} onClick={() => onClose(false)}>
                        {t("spaceModeration.cancel")}
                    </Button>
                    <Button
                        disabled={busy || !dirty || Boolean(problem)}
                        aria-disabled={busy || !dirty || Boolean(problem)}
                        onClick={() => void save()}
                    >
                        {busy ? t("spaceModeration.saving") : t("spaceModeration.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The line over the composer in a space with rules: that they exist and are
 * checked here, and the list one press away. Also says so when the space has
 * rules this device could not check, rather than applying them silently or
 * dropping them silently.
 */
export function SpaceModerationBanner() {
    const t = useTranslations("chat");
    const state = useModerationContext();
    const [open, setOpen] = useState(false);
    if (state.kind === "none") return null;
    if (state.kind === "unverified") {
        return (
            <p className="mb-1 px-1 text-xs text-muted-foreground">
                {t("spaceModeration.unverified")}
            </p>
        );
    }
    if (!state.policy.enabled || !state.policy.rules.length) return null;
    return (
        <div className="mb-1 flex min-w-0 items-center gap-2 px-1 text-xs text-muted-foreground">
            <span className="min-w-0 truncate" title={t("spaceModeration.banner")}>
                {t("spaceModeration.banner")}
            </span>
            <button
                type="button"
                className="shrink-0 rounded underline-offset-2 hover:underline focus-visible:underline"
                onClick={() => setOpen(true)}
            >
                {t("spaceModeration.view")}
            </button>
            {open ? <RulesList policy={state.policy} onClose={() => setOpen(false)} /> : null}
        </div>
    );
}
