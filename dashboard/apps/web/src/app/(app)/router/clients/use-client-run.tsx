"use client";

/**
 * The changes to one device that are one press: kick it, send it away for a while,
 * ban it, take either back, fix its address.
 * Shared by the sheet and by a row's menu, so both ask the same questions (the extra
 * yes for the operator's own machine, the router saying filtering is off) and write
 * the same way. Each change is shown at once and put back if the router refuses.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { useState } from "react";
import { TimeoutDialog } from "./timeout-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";

export type Local = Partial<
    Pick<Client, "blocked" | "timeoutUntil" | "restriction" | "limit" | "policy" | "fixed">
>;

export function useClientRun(routerId: string, onChanged: () => void) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    const [busy, setBusy] = useState<string | null>(null);
    const [local, setLocal] = useState<Local>({});
    const [target, setTarget] = useState<string | null>(null);
    /** The device a length of time is being picked for. */
    const [timing, setTiming] = useState<Client | null>(null);

    /**
     * Applies `patch` at once; puts it back if the call fails, or answers null because
     * the reader said no. Returns whether it held.
     */
    async function run(
        key: string,
        patch: Local,
        call: () => Promise<{ error?: string } | null>,
        done: string | (() => string)
    ): Promise<boolean> {
        setBusy(key);
        setLocal((current) => ({ ...current, ...patch }));
        const answer = await call().catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer === null) {
            setLocal({});
            return false;
        }
        if (answer.error !== undefined) {
            setLocal({});
            await confirm({ title: answer.error, alert: true });
        } else toast.show({ title: typeof done === "string" ? done : done() });
        onChanged();
        return answer.error === undefined;
    }

    /** The extra yes cutting off the machine the operator is on needs. */
    async function confirmSelf(client: Client, body: string): Promise<boolean> {
        if (!client.self) return true;
        return confirm({
            title: t("devices.self.title"),
            description: body,
            confirmLabel: t("devices.self.confirm"),
            danger: true
        });
    }

    /** `client` with what was just asked for it on top, when the last change was to it. */
    function shown(client: Client): Client {
        return target === client.mac ? { ...client, ...local } : client;
    }

    async function kick(client: Client) {
        const yes = client.self
            ? await confirmSelf(client, t("devices.self.kickBody"))
            : await confirm({
                  title: t("devices.kick.title", { name: client.name || client.mac }),
                  description: t("devices.kick.body"),
                  confirmLabel: t("devices.kick.confirm"),
                  danger: true
              });
        if (!yes) return;
        setTarget(client.mac);
        let how: "wifi" | "minute" = "wifi";
        await run(
            "kick",
            {},
            async () => {
                const answer = await actions.kickClientAction({
                    routerId,
                    mac: client.mac,
                    confirmSelf: client.self
                });
                if (answer.error === undefined) how = answer.outcome;
                return answer;
            },
            () => t(`devices.kick.done.${how}`)
        );
    }

    /** Null lets the device back in before its time. */
    async function sendAway(client: Client, minutes: number | null) {
        setTiming(null);
        setTarget(client.mac);
        await run(
            "timeout",
            {
                timeoutUntil:
                    minutes === null ? null : new Date(Date.now() + minutes * 60_000).toISOString()
            },
            () =>
                actions.timeoutClientAction({
                    routerId,
                    mac: client.mac,
                    minutes,
                    confirmSelf: client.self
                }),
            minutes === null ? t("devices.timeout.ended") : t("devices.timeout.done")
        );
    }

    async function block(client: Client) {
        const yes = client.self
            ? await confirmSelf(client, t("devices.self.blockBody"))
            : await confirm({
                  title: t("devices.actions.blockTitle"),
                  description: t("devices.actions.blockBody"),
                  confirmLabel: t("devices.actions.block"),
                  danger: true
              });
        if (!yes) return;
        await setBlocked(client, true);
    }

    const unblock = (client: Client) => setBlocked(client, false);

    /** Bans or unbans the device, and says when a Wi-Fi controller did not take its part. */
    async function setBlocked(client: Client, blocked: boolean) {
        setTarget(client.mac);
        let wifiMissed = false;
        await run(
            "block",
            blocked ? { blocked, timeoutUntil: null } : { blocked },
            async () => {
                const answer = await actions.blockClientAction({
                    routerId,
                    mac: client.mac,
                    blocked,
                    ...(blocked ? { confirmSelf: client.self } : {})
                });
                wifiMissed = answer.error === undefined && answer.outcome === "wifiMissed";
                return answer;
            },
            t(blocked ? "devices.actions.blocked" : "devices.actions.unblocked")
        );
        if (wifiMissed)
            await confirm({
                title: t("devices.wifiMissed.title"),
                description: t(
                    blocked ? "devices.wifiMissed.banned" : "devices.wifiMissed.unbanned"
                ),
                alert: true
            });
    }

    async function fix(client: Client, fixed: boolean) {
        const send = (allowFiltering: boolean) =>
            actions.fixedClientAction({ routerId, mac: client.mac, fixed, allowFiltering });
        setTarget(client.mac);
        await run(
            "fixed",
            { fixed },
            async () => {
                const answer = await send(false);
                if (answer.error === undefined || answer.code !== "filteringOff") return answer;
                const again = await confirm({
                    title: t("applyTitle"),
                    description: t("equipment.filteringAgain"),
                    confirmLabel: t("apply")
                });
                return again ? send(true) : null;
            },
            fixed ? t("devices.actions.fixedMade") : t("devices.actions.fixedReleased")
        );
    }

    return {
        busy,
        local,
        setLocal,
        shown,
        run,
        confirm,
        confirmElement: (
            <>
                {confirmElement}
                {timing ? (
                    <TimeoutDialog
                        client={timing}
                        onClose={() => setTiming(null)}
                        onConfirm={(minutes) => void sendAway(timing, minutes)}
                    />
                ) : null}
            </>
        ),
        confirmSelf,
        kick,
        /** Asks how long for, then sends the device away. */
        timeOut: setTiming,
        letBack: (client: Client) => sendAway(client, null),
        block,
        unblock,
        fix
    };
}
