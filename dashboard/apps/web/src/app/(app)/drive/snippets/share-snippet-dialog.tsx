"use client";

/**
 * How a snippet is shared: private, anyone with the link, or named people, plus
 * the limits that link carries - a password, an expiry, a view cap, burn after
 * reading, and where it may be opened from.
 *
 * Turning sharing on mints a fresh link and shows it once here with a copy
 * button. Re-opening a snippet that was revoked mints a new one too, so a link
 * somebody was told to forget never starts working again.
 */

import {
    LinkAdvancedFields,
    EMPTY_LINK_ADVANCED,
    linkHoursIncomplete,
    linkPeopleLimits,
    type LinkAdvancedValue
} from "@/components/link-advanced-fields";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { shareSnippetAction } from "./snippet-actions";
import { DirectoryPicker } from "@/components/directory-picker";
import { Check, Copy, Link2, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Checkbox
} from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** What the dialog needs to know about the snippet it is opened on. */
export interface SnippetSharing {
    id: string;
    title: string;
    visibility: string;
    burnAfterRead: boolean;
    maxViews: number | null;
    expiresAt: string | null;
}

const VISIBILITIES = [
    { value: "private", label: "snippetShare.visibility.private" },
    { value: "link", label: "snippetShare.visibility.link" },
    { value: "invite", label: "snippetShare.visibility.invite" }
] as const satisfies readonly { value: string; label: NamespaceKey<"drive"> }[];

/** Split a comma or space separated field into its entries. */
function entries(value: string): string[] {
    return value
        .split(/[\s,]+/)
        .map((item) => item.trim())
        .filter(Boolean);
}

export function ShareSnippetDialog({
    snippet,
    onOpenChange,
    onSaved
}: {
    snippet: SnippetSharing | null;
    onOpenChange: (open: boolean) => void;
    onSaved: (id: string, visibility: string) => void;
}) {
    const t = useTranslations("drive");
    const [visibility, setVisibility] = useState("link");
    const [burn, setBurn] = useState(false);
    const [advanced, setAdvanced] = useState<LinkAdvancedValue>(EMPTY_LINK_ADVANCED);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [url, setUrl] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

    // Re-seed every time the dialog opens on another snippet, so it never shows
    // the previous one's settings or, worse, the previous one's link.
    useEffect(() => {
        if (!snippet) return;
        setVisibility(snippet.visibility === "private" ? "link" : snippet.visibility);
        setBurn(snippet.burnAfterRead);
        setAdvanced(EMPTY_LINK_ADVANCED);
        setError(null);
        setUrl(null);
        setCopied(false);
    }, [snippet]);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!snippet) return;
        const form = new FormData(event.currentTarget);
        const password = advanced.password.trim();
        // Burn after reading is one view by definition, so a cap beside it is moot.
        const maxViews = burn ? "" : advanced.maxUses.trim();
        const expiresAt = advanced.expiresAt;
        const invited = entries(String(form.get("inviteUsers") ?? ""));

        if (visibility === "invite" && invited.length === 0) {
            setError("Name at least one person, or share it with anyone holding the link.");
            return;
        }

        setPending(true);
        setError(null);
        const result = await shareSnippetAction(snippet.id, {
            visibility,
            password: password || null,
            maxViews: maxViews ? Number(maxViews) : null,
            expiresAt: expiresAt || null,
            burnAfterRead: burn,
            inviteUsers: invited,
            allowedCidrs: advanced.allowedCidrs,
            allowedCountries: advanced.allowedCountries,
            allowedContinents: advanced.allowedContinents,
            ...linkPeopleLimits(advanced),
            ...(visibility === "invite" ? { requireLogin: false, allowedUsers: [] } : {})
        });
        setPending(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        if (visibility === "private" || !result.url) {
            onSaved(snippet.id, visibility);
            return;
        }
        setUrl(result.url);
    }

    return (
        <Dialog open={snippet !== null} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("snippetShare.shareThisSnippet")}</DialogTitle>
                    <DialogDescription>{snippet?.title}</DialogDescription>
                </DialogHeader>

                {url ? (
                    <div className="flex flex-col gap-3">
                        <p className="text-sm text-muted-foreground">
                            {t("snippetShare.anyoneWithThisLinkCan")}
                        </p>
                        <div className="flex items-center gap-2">
                            <Input readOnly value={url} className="font-mono text-xs" />
                            <Button
                                type="button"
                                size="icon"
                                variant="secondary"
                                title={t("snippetShare.copyTheLink")}
                                aria-label={t("snippetShare.copyTheLink")}
                                onClick={async () => {
                                    await writeClipboardText(url);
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
                        <div className="flex justify-end">
                            <Button
                                type="button"
                                onClick={() => snippet && onSaved(snippet.id, visibility)}
                            >
                                {t("snippetShare.done")}
                            </Button>
                        </div>
                    </div>
                ) : (
                    <form onSubmit={onSubmit} className="flex flex-col gap-3">
                        <label className="flex flex-col gap-1 text-sm">
                            {t("snippetShare.whoCanOpenIt")}
                            <Select
                                value={visibility}
                                onValueChange={setVisibility}
                                options={VISIBILITIES.map((one) => ({
                                    value: one.value,
                                    label: t(one.label)
                                }))}
                                aria-label={t("snippetShare.whoCanOpenIt")}
                            />
                        </label>

                        {visibility === "invite" ? (
                            <label className="flex flex-col gap-1 text-sm">
                                {t("snippetShare.people")}
                                <DirectoryPicker
                                    mode="text"
                                    name="inviteUsers"
                                    multiple
                                    placeholder={t("snippetShare.usernameOrEmailCommaSeparated")}
                                    aria-label={t("snippetShare.peopleWhoMayOpenIt")}
                                />
                            </label>
                        ) : null}

                        {visibility === "private" ? (
                            <p className="text-sm text-muted-foreground">
                                {t("snippetShare.anyLinkThisSnippetHas")}
                            </p>
                        ) : (
                            <>
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={burn}
                                        onChange={(event) => setBurn(event.target.checked)}
                                    />
                                    {t("snippetShare.deleteTheTextOnceIt")}
                                </label>
                                <LinkAdvancedFields
                                    value={advanced}
                                    onChange={setAdvanced}
                                    // A burned snippet is one view by definition; an
                                    // invite snippet already names its accounts.
                                    omit={[
                                        ...(burn ? (["uses"] as const) : []),
                                        ...(visibility === "invite"
                                            ? (["signin", "people"] as const)
                                            : [])
                                    ]}
                                    usesLabel={t("snippetShare.maxViews")}
                                    idPrefix="snippet-share"
                                />
                            </>
                        )}

                        {error ? <p className="text-sm text-danger">{error}</p> : null}
                        <div className="mt-1 flex justify-end">
                            <Button
                                type="submit"
                                disabled={pending || linkHoursIncomplete(advanced)}
                            >
                                {pending ? (
                                    <Loader2 className="size-4 animate-spin" />
                                ) : (
                                    <Link2 className="size-4" />
                                )}
                                {visibility === "private"
                                    ? t("snippetShare.makeItPrivate")
                                    : t("snippetShare.share")}
                            </Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
