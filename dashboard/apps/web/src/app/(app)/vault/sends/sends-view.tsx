"use client";

/**
 * Sends: handing something out of the vault to somebody who has no vault.
 *
 * The key is minted here and goes in the link's fragment, so the server holds a
 * name and a payload it cannot read - the same trade as a sealed snippet, and
 * the reason the link is shown once with a copy button rather than kept on the
 * page. Losing it loses the Send.
 *
 * The derivation is Bitwarden's, so a link made here opens in their apps and a
 * Send made there appears in this list.
 */

import * as crypto from "@/lib/vault/crypto";
import { useVaultSession } from "../vault-session";
import type { SymmetricKey } from "@/lib/vault/crypto";
import { useConfirm } from "@/components/confirm-dialog";
import { useEffect, useState, type FormEvent } from "react";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Check, Copy, Loader2, Plus, SendHorizontal, Shield, Trash2 } from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Textarea,
    useResetOnOpen,
    removingRow,
    cn
} from "@polaris/ui";
import {
    createSendAction,
    deleteSendAction,
    setSendRulesAction,
    vaultContentsAction
} from "../vault-actions";
import {
    LinkAdvancedFields,
    EMPTY_LINK_ADVANCED,
    linkExpiry,
    linkAddressRules,
    linkGuardFields,
    linkPeopleLimits,
    linkHoursIncomplete,
    type LinkAdvancedValue
} from "@/components/link-advanced-fields";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** How long a Send lasts unless somebody says otherwise. */
const EXPIRY_OPTIONS = [
    { value: "1", key: "share.lifetimes.d1" },
    { value: "7", key: "share.lifetimes.d7" },
    { value: "30", key: "share.lifetimes.d30" }
] as const;

interface SendRow {
    id: string;
    name: string;
    accessCount: number;
    maxAccessCount: number | null;
    deletionDate: string;
    disabled: boolean;
    hasPassword: boolean;
    /** Polaris's own rules, outside the Send protocol. */
    rules: LinkAdvancedValue;
}

/** The rules part of a value, as the Send actions take it. */
function sendRules(value: LinkAdvancedValue) {
    return { ...linkAddressRules(value), ...linkPeopleLimits(value) };
}

/** A Send's stored rules as the value the section edits. */
function rulesValue(
    stored: Awaited<ReturnType<typeof vaultContentsAction>>["sendRules"][string] | undefined
): LinkAdvancedValue {
    if (!stored) return EMPTY_LINK_ADVANCED;
    return {
        ...EMPTY_LINK_ADVANCED,
        allowedCidrs: stored.allowedCidrs,
        allowedCountries: stored.allowedCountries,
        allowedContinents: stored.allowedContinents,
        ...linkGuardFields(stored.guards)
    };
}

/** Whether a value needs a Polaris account, which no Bitwarden app carries. */
function needsAccount(value: LinkAdvancedValue): boolean {
    return value.requireLogin || value.allowedUsers.length > 0;
}

export function SendsView() {
    const format = useDisplayFormat();
    const t = useTranslations("vault");
    const { key } = useVaultSession();
    const [rows, setRows] = useState<SendRow[]>([]);
    const [loading, setLoading] = useState(false);
    const [creating, setCreating] = useState(false);
    const [composing, setComposing] = useState(false);
    const [link, setLink] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [days, setDays] = useState("7");
    // Password, expiry and the cap are the Send's own protocol fields; the
    // address rules are Polaris's. One section draws them all, as on every link.
    const [advanced, setAdvanced] = useState<LinkAdvancedValue>(EMPTY_LINK_ADVANCED);
    useResetOnOpen(composing, () => {
        setDays("7");
        setAdvanced(EMPTY_LINK_ADVANCED);
        setError(null);
    });
    const [limiting, setLimiting] = useState<SendRow | null>(null);
    const [rulesDraft, setRulesDraft] = useState<LinkAdvancedValue>(EMPTY_LINK_ADVANCED);
    const [savingRules, setSavingRules] = useState(false);
    const [rulesError, setRulesError] = useState<string | null>(null);
    useResetOnOpen(limiting !== null, () => {
        setRulesError(null);
    });
    const [confirm, confirmDialog] = useConfirm();

    async function load(withKey: SymmetricKey): Promise<void> {
        setLoading(true);
        const contents = await vaultContentsAction();
        const opened: SendRow[] = [];
        for (const raw of contents.sends) {
            opened.push({
                id: String(raw.id ?? ""),
                name: (await crypto.decrypt(String(raw.name ?? ""), withKey)) ?? "",
                accessCount: Number(raw.accessCount ?? 0),
                maxAccessCount:
                    raw.maxAccessCount === null || raw.maxAccessCount === undefined
                        ? null
                        : Number(raw.maxAccessCount),
                deletionDate: String(raw.deletionDate ?? ""),
                disabled: raw.disabled === true,
                hasPassword: raw.password !== null,
                rules: rulesValue(contents.sendRules[String(raw.id ?? "")])
            });
        }
        setRows(opened);
        setLoading(false);
    }

    useEffect(() => {
        if (key) void load(key);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    async function onCreate(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!key) return;
        const form = new FormData(event.currentTarget);
        const name = String(form.get("name") ?? "").trim();
        const text = String(form.get("text") ?? "");
        const password = advanced.password.trim();
        const lifetime = Number(days);
        const deletionDate = new Date(Date.now() + lifetime * 24 * 60 * 60 * 1000);
        // The expiry is a day; it ends when that day does, in the reader's time.
        const expirationDate = linkExpiry(advanced.expiresAt);
        if (!name || !text) {
            setError(t("sends.needsBoth"));
            return;
        }
        if (expirationDate && expirationDate.getTime() > deletionDate.getTime()) {
            setError(t("sends.expiresAfterDeletion"));
            return;
        }

        setCreating(true);
        setError(null);
        try {
            // 16 bytes: the whole secret of the link, and everything below is
            // derived from it.
            const urlKey = window.crypto.getRandomValues(new Uint8Array(16));
            const sendKey = await crypto.deriveSendKey(urlKey);
            const result = await createSendAction(
                {
                    type: 0,
                    name: await crypto.encrypt(name, sendKey),
                    notes: null,
                    // The link key, wrapped under the vault key, so this account's
                    // other devices can rebuild the link without being told it.
                    key: await crypto.encryptBytes(urlKey, key),
                    text: { text: await crypto.encrypt(text, sendKey), hidden: false },
                    password: password ? await crypto.sendPasswordHash(password, urlKey) : null,
                    maxAccessCount: advanced.maxUses ? Number(advanced.maxUses) : null,
                    expirationDate: expirationDate ? expirationDate.toISOString() : null,
                    deletionDate: deletionDate.toISOString(),
                    disabled: false,
                    hideEmail: true
                },
                sendRules(advanced)
            );
            if (result.error || !result.url) {
                setError(result.error ?? t("sends.notCreated"));
                return;
            }
            setLink(
                `${result.url}#${crypto.toBase64(urlKey).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`
            );
            setCopied(false);
            // The dialog's form goes with it, so the next one opens empty.
            setComposing(false);
            setAdvanced(EMPTY_LINK_ADVANCED);
            await load(key);
        } finally {
            setCreating(false);
        }
    }

    async function saveRules() {
        if (!limiting || !key) return;
        setSavingRules(true);
        setRulesError(null);
        const result = await setSendRulesAction(limiting.id, sendRules(rulesDraft));
        setSavingRules(false);
        if (result.error) {
            setRulesError(result.error);
            return;
        }
        setLimiting(null);
        await load(key);
    }

    const [removingId, setRemovingId] = useState<string | null>(null);

    async function onDelete(row: SendRow) {
        await confirm({
            title: t("sends.deleteTitle", { name: row.name }),
            description: t("sends.deleteBody"),
            confirmLabel: t("vaults.delete"),
            danger: true,
            run: async () => {
                if (!key) return;
                // A shared secret: it stays, dimmed, until the server has deleted it.
                setRemovingId(row.id);
                await deleteSendAction(row.id);
                await load(key);
                setRemovingId(null);
            }
        });
    }

    return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 max-sm:[&_button:not([role])]:min-h-11 max-sm:[&_button:not([role])]:min-w-11">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                        {t("sends.title")}
                    </h1>
                    <p className="text-sm text-muted-foreground">{t("sends.intro")}</p>
                </div>
                <Button
                    size="sm"
                    onClick={() => {
                        setError(null);
                        setComposing(true);
                    }}
                >
                    <Plus className="size-4" />
                    {t("sends.newSend")}
                </Button>
            </div>

            {link ? (
                <Card>
                    <CardBody className="flex flex-col gap-2">
                        <p className="text-sm">{t("sends.copyNow")}</p>
                        <div className="flex items-center gap-2">
                            <Input
                                readOnly
                                value={link}
                                className="min-w-0 flex-1 font-mono text-xs"
                            />
                            <Button
                                type="button"
                                size="icon"
                                className="shrink-0"
                                variant="secondary"
                                title={t("sends.copyLink")}
                                aria-label={t("sends.copyLink")}
                                onClick={async () => {
                                    await writeClipboardText(link);
                                    setCopied(true);
                                }}
                            >
                                {copied ? (
                                    <Check className="size-4 text-success" />
                                ) : (
                                    <Copy className="size-4" />
                                )}
                            </Button>
                        </div>
                    </CardBody>
                </Card>
            ) : null}

            <Dialog open={composing} onOpenChange={(open) => !creating && setComposing(open)}>
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{t("sends.newTitle")}</DialogTitle>
                        <DialogDescription>{t("sends.intro")}</DialogDescription>
                    </DialogHeader>
                    <form onSubmit={onCreate} className="flex flex-col gap-3">
                        <label className="flex flex-col gap-1 text-sm">
                            {t("sends.what")}
                            <Input name="name" autoFocus placeholder={t("sends.whatPlaceholder")} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                            {t("sends.text")}
                            <Textarea name="text" rows={4} className="font-mono text-xs" />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1 text-sm sm:max-w-xs">
                            {t("sends.lasts")}
                            <Select
                                name="days"
                                value={days}
                                onValueChange={setDays}
                                options={EXPIRY_OPTIONS.map((option) => ({
                                    value: option.value,
                                    label: t(option.key)
                                }))}
                                aria-label={t("sends.lastsLabel")}
                            />
                        </label>
                        <LinkAdvancedFields
                            value={advanced}
                            onChange={setAdvanced}
                            usesLabel={t("sends.maxViews")}
                            idPrefix="send"
                        />
                        {needsAccount(advanced) ? (
                            <p className="text-xs text-muted-foreground">
                                {t("sends.browserOnly")}
                            </p>
                        ) : null}
                        {error ? <p className="text-sm text-danger">{error}</p> : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={creating}
                                onClick={() => setComposing(false)}
                            >
                                {t("sends.cancel")}
                            </Button>
                            <Button
                                type="submit"
                                disabled={creating || linkHoursIncomplete(advanced)}
                            >
                                {creating ? <Loader2 className="size-4 animate-spin" /> : null}
                                {t("sends.create")}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            {loading ? (
                <Card>
                    <CardBody className="p-6 text-center text-sm text-muted-foreground">
                        {t("sends.loading")}
                    </CardBody>
                </Card>
            ) : rows.length === 0 ? (
                <Card>
                    <CardBody className="p-6 text-center text-sm text-muted-foreground">
                        {t("sends.empty")}
                    </CardBody>
                </Card>
            ) : (
                <div className="flex flex-col gap-2">
                    {rows.map((row) => (
                        <Card key={row.id} inert={removingId === row.id || undefined} className={cn(removingId === row.id && removingRow)}>
                            <CardBody className="flex flex-wrap items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-3">
                                    <SendHorizontal className="size-4 shrink-0 text-primary" />
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-medium">
                                            {row.name || t("sends.untitled")}
                                        </p>
                                        <p className="truncate text-xs text-muted-foreground">
                                            {t("sends.opened", {
                                                count: row.accessCount,
                                                max: row.maxAccessCount ?? "none",
                                                until: format.date(row.deletionDate)
                                            })}
                                        </p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-1">
                                    {row.hasPassword ? (
                                        <Badge variant="neutral">{t("app.fields.password")}</Badge>
                                    ) : null}
                                    {row.disabled ? (
                                        <Badge variant="warning">{t("sends.off")}</Badge>
                                    ) : null}
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        title={t("sends.whereItOpens")}
                                        aria-label={t("sends.whereItOpensNamed", {
                                            name: row.name
                                        })}
                                        onClick={() => {
                                            setRulesDraft(row.rules);
                                            setRulesError(null);
                                            setLimiting(row);
                                        }}
                                    >
                                        <Shield className="size-4" />
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        title={t("vaults.delete")}
                                        aria-label={t("vaults.deleteNamed", { name: row.name })}
                                        onClick={() => onDelete(row)}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </div>
                            </CardBody>
                        </Card>
                    ))}
                </div>
            )}
            <Dialog
                open={limiting !== null}
                onOpenChange={(open) => (open ? undefined : setLimiting(null))}
            >
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle className="truncate">
                            {t("sends.whereItOpensNamed", { name: limiting?.name ?? "" })}
                        </DialogTitle>
                        <DialogDescription>{t("sends.whereItOpensHint")}</DialogDescription>
                    </DialogHeader>
                    {/* The password, expiry and cap are the Send's own protocol
                        fields, which every Bitwarden app edits; only Polaris's
                        rules are changed here. */}
                    <LinkAdvancedFields
                        value={rulesDraft}
                        onChange={setRulesDraft}
                        omit={["password", "expiry", "uses"]}
                        idPrefix={`send-${limiting?.id ?? ""}`}
                    />
                    <p className="text-xs text-muted-foreground">{t("sends.browserOnly")}</p>
                    {rulesError ? <p className="text-sm text-danger">{rulesError}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={() => setLimiting(null)}>
                            {t("sends.cancel")}
                        </Button>
                        <Button
                            disabled={
                                savingRules ||
                                !limiting ||
                                linkHoursIncomplete(rulesDraft) ||
                                JSON.stringify(sendRules(rulesDraft)) ===
                                    JSON.stringify(sendRules(limiting.rules))
                            }
                            onClick={() => void saveRules()}
                        >
                            {savingRules ? <Loader2 className="size-4 animate-spin" /> : null}
                            {t("sends.saveRules")}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
            {confirmDialog}
        </div>
    );
}
