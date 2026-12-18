"use client";

/**
 * The changes to one device that are one press: block, unblock, fix its address.
 * Shared by the sheet and by a row's menu, so both ask the same questions (the extra
 * yes for the operator's own machine, the router saying filtering is off) and write
 * the same way. Each change is shown at once and put back if the router refuses.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";

export type Local = Partial<Pick<Client, "blocked" | "restriction" | "limit" | "policy" | "fixed">>;

export function useClientRun(routerId: string, onChanged: () => void) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    const [busy, setBusy] = useState<string | null>(null);
    const [local, setLocal] = useState<Local>({});
    const [target, setTarget] = useState<string | null>(null);

    /**
     * Applies `patch` at once; puts it back if the call fails, or answers null because
     * the reader said no. Returns whether it held.
     */
    async function run(
        key: string,
        patch: Local,
        call: () => Promise<{ error?: string } | null>,
        done: string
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
        } else toast.show({ title: done });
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
        setTarget(client.mac);
        await run(
                "block",
                { blocked: true },
                () =>
                    actions.blockClientAction({
                        routerId,
                        mac: client.mac,
                        blocked: true,
                        confirmSelf: client.self
                    }),
                t("devices.actions.blocked")
            );
    }

    async function unblock(client: Client) {
        setTarget(client.mac);
        await run(
            "block",
            { blocked: false },
            () => actions.blockClientAction({ routerId, mac: client.mac, blocked: false }),
            t("devices.actions.unblocked")
        );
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
        confirmElement,
        confirmSelf,
        block,
        unblock,
        fix
    };
}
