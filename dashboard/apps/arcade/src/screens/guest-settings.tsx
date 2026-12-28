"use client";

/**
 * Games' settings for everybody on this Polaris, drawn inside Management >
 * Polaris apps > Games > Settings: whether joining a game by its link or code
 * needs an account.
 */

import { useArcadeT } from "./i18n";
import { useEffect, useState } from "react";
import { SegmentedControl, Skeleton } from "@polaris/ui";
import type { GuestPolicy } from "../lib/guest-policy";
import { loadGuestPolicyAction, saveGuestPolicyAction } from "../actions/guest-policy";

export function GuestSettings() {
    const t = useArcadeT();
    const [policy, setPolicy] = useState<GuestPolicy | null>(null);
    const [canManage, setCanManage] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let live = true;
        loadGuestPolicyAction()
            .then((answer) => {
                if (!live) return;
                setPolicy(answer.policy);
                setCanManage(answer.canManage);
            })
            .catch(() => live && setFailed(true));
        return () => {
            live = false;
        };
    }, []);

    const choose = (next: GuestPolicy) => {
        const before = policy;
        setPolicy(next);
        setFailed(false);
        saveGuestPolicyAction(next)
            .then((answer) => {
                setPolicy(answer.policy);
                if (!answer.ok) setFailed(true);
            })
            .catch(() => {
                setPolicy(before);
                setFailed(true);
            });
    };

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{t("settings.guests.title")}</span>
                <span className="text-xs text-muted-foreground">{t("settings.guests.hint")}</span>
            </div>
            {policy === null && !failed ? (
                <Skeleton className="h-9 w-80 max-w-full" />
            ) : policy ? (
                <SegmentedControl
                    value={policy}
                    onValueChange={(value) => choose(value as GuestPolicy)}
                    options={[
                        { value: "host", label: t("settings.guests.host"), disabled: !canManage },
                        { value: "always", label: t("settings.guests.always"), disabled: !canManage },
                        { value: "never", label: t("settings.guests.never"), disabled: !canManage }
                    ]}
                />
            ) : null}
            {failed && (
                <p role="alert" className="text-xs text-danger">
                    {t("settings.guests.failed")}
                </p>
            )}
        </section>
    );
}
