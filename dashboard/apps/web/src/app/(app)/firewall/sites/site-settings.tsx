"use client";

/**
 * A site's settings: where it forwards, how it is encrypted, the oldest TLS accepted,
 * and the on/off switch. A save is only offered when something differs from what is
 * stored. Removing asks first, in the app's own dialog.
 */

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { Button, Input, Select, Switch } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    MIN_TLS_VERSIONS,
    isTunnelTarget,
    reconcileOrigin,
    type MinTls,
    type TlsMode
} from "@/lib/firewall/protected-site";
import { deleteSiteAction, updateSiteAction } from "./actions";

export interface SettingsSite {
    id: string;
    hostname: string;
    originUrl: string;
    mode: "dns" | "tunnel";
    tlsMode: TlsMode;
    minTls: MinTls;
    enabled: boolean;
}

export function SiteSettings({ site }: { site: SettingsSite }) {
    const tc = useTranslations("common");
    const [deletingSite, setDeletingSite] = useState(false);
    const t = useTranslations("firewall");
    const router = useRouter();
    const [confirm, dialog] = useConfirm();
    const [origin, setOrigin] = useState(site.originUrl);
    const [tlsMode, setTlsMode] = useState<TlsMode>(site.tlsMode);
    const [minTls, setMinTls] = useState<MinTls>(site.minTls);
    const [enabled, setEnabled] = useState(site.enabled);
    const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
    const [pending, start] = useTransition();

    // Only what changed is sent: the mode and the origin's scheme are one fact, so an
    // untouched origin must not be asserted against a changed mode.
    const originChanged = origin.trim() !== site.originUrl;
    const modeChanged = tlsMode !== site.tlsMode;
    const settled = reconcileOrigin(site.originUrl, site.tlsMode, {
        ...(originChanged ? { origin } : {}),
        ...(modeChanged ? { tlsMode } : {})
    });
    const tunnel = site.mode === "tunnel";
    // A tunnel's origin is the connector's target (a name or IPv4 address), and a
    // certificate cannot be verified against a name the edge never dials.
    const originClash =
        settled === null ||
        settled.origin.host === site.hostname ||
        (tunnel && (!isTunnelTarget(settled.origin.host) || settled.tlsMode === "strict"));
    const dirty =
        originChanged ||
        modeChanged ||
        minTls !== site.minTls ||
        enabled !== site.enabled;

    function save(): void {
        if (!dirty || originClash || pending) return;
        start(async () => {
            const result = await updateSiteAction({
                id: site.id,
                ...(originChanged ? { origin } : {}),
                ...(modeChanged ? { tlsMode } : {}),
                minTls,
                enabled
            });
            if (result.ok) {
                setMessage({ text: t("sites.settings.saved"), bad: false });
                router.refresh();
            } else setMessage({ text: result.error, bad: true });
        });
    }

    async function remove(): Promise<void> {
        await confirm({
            title: t("sites.settings.deleteTitle"),
            description: t("sites.settings.deleteBody", { name: site.hostname }),
            confirmLabel: t("sites.settings.danger"),
            cancelLabel: t("sites.settings.cancel"),
            danger: true,
            run: removeNow
        });
    }

    async function removeNow() {
        // Protection in front of a host: stay until the server has removed it.
        setDeletingSite(true);
        const result = await deleteSiteAction(site.id);
        if (result.ok) return router.push("/firewall/sites");
        setDeletingSite(false);
        setMessage({ text: result.error, bad: true });
    }

    return (
        <div className="flex max-w-xl flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm">
                <span>{t("sites.new.origin")}</span>
                <Input
                    value={origin}
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={originClash ? true : undefined}
                    onChange={(event) => setOrigin(event.target.value)}
                />
                <span className={originClash ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                    {originClash
                        ? t("sites.errors.invalid")
                        : tunnel
                          ? originChanged
                            ? t("sites.settings.connectorAgain")
                            : t("sites.new.originHintTunnel")
                          : t("sites.new.originHint")}
                </span>
            </label>
            <div className="flex flex-col gap-1.5 text-sm">
                <span>{t("sites.new.tls")}</span>
                <Select
                    value={tlsMode}
                    aria-label={t("sites.new.tls")}
                    options={[
                        { value: "flexible", label: t("sites.new.tlsFlexible") },
                        { value: "full", label: t("sites.new.tlsFull") },
                        ...(tunnel ? [] : [{ value: "strict", label: t("sites.new.tlsStrict") }])
                    ]}
                    onValueChange={(value) => setTlsMode(value as TlsMode)}
                />
                <span className="text-xs text-muted-foreground">{t("sites.new.tlsHint")}</span>
            </div>
            <div className="flex flex-col gap-1.5 text-sm">
                <span>{t("sites.new.minTls")}</span>
                <Select
                    value={minTls}
                    aria-label={t("sites.new.minTls")}
                    options={MIN_TLS_VERSIONS.map((version) => ({ value: version, label: version }))}
                    onValueChange={(value) => setMinTls(value as MinTls)}
                />
            </div>
            <div className="flex items-start justify-between gap-4 text-sm">
                <div className="flex min-w-0 flex-col gap-0.5">
                    <span>{t("sites.settings.enabled")}</span>
                    <span className="text-xs text-muted-foreground">
                        {t("sites.settings.enabledHint")}
                    </span>
                </div>
                <Switch
                    checked={enabled}
                    aria-label={t("sites.settings.enabled")}
                    onChange={setEnabled}
                />
            </div>
            {message ? (
                <p
                    role={message.bad ? "alert" : "status"}
                    className={message.bad ? "text-sm text-danger" : "text-sm text-muted-foreground"}
                >
                    {message.text}
                </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    aria-disabled={!dirty || originClash || pending}
                    disabled={!dirty || originClash || pending}
                    onClick={save}
                >
                    {t("sites.settings.save")}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    disabled={deletingSite}
                    onClick={() => void remove()}
                >
                    {deletingSite ? tc("optimistic.deleting") : t("sites.settings.delete")}
                </Button>
            </div>
            {dialog}
        </div>
    );
}
