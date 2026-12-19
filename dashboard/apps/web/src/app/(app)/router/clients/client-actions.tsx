"use client";

/**
 * What can be done to one device from its sheet: name it, block it, keep it off the
 * internet or off named places (always or at certain hours), cap its speed, give it
 * a policy, fix its address. Each change is written to the router with its undo
 * waiting there until the router has answered again, so a button here is safe to
 * press.
 *
 * Changes show at once and are put back if the router refuses: the sheet keeps what
 * was asked as `local` on top of the row it was opened from, and drops it when the
 * answer is an error or when the list reads the router again.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "../router-field";
import { useEffect, useState } from "react";
import { RestrictionFields } from "./restriction-fields";
import { useConfirm } from "@/components/confirm-dialog";
import { usePolicies } from "./policy-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";
import { Ban, Gauge, Loader2, Pin, Save, ShieldCheck, Users } from "lucide-react";
import {
    draftOf,
    limitOf,
    restrictionOf,
    sameLimit,
    sameRestriction,
    type Draft
} from "./restriction-draft";

type Local = Partial<Pick<Client, "blocked" | "restriction" | "limit" | "policy" | "fixed">>;

const NO_POLICY = "none";

export function ClientActions({
    routerId,
    client,
    onChanged,
    onManagePolicies
}: {
    routerId: string;
    client: Client;
    /** Called once a change has been made, so the list reads the router again. */
    onChanged: () => void;
    /** Opens the policies dialog in place of this sheet: one modal at a time. */
    onManagePolicies: () => void;
}) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    const [busy, setBusy] = useState<string | null>(null);
    const [name, setName] = useState(client.customName);
    const [local, setLocal] = useState<Local>({});
    const policies = usePolicies(routerId);
    // What is true now, as far as this sheet knows: the row, with what was just asked on top.
    const shown = { ...client, ...local };
    // Only what the reader changed is held: until then the form follows the device, and
    // the list being read again never takes back what they are typing.
    const [edited, setEdited] = useState<Draft | null>(null);
    const draft = edited ?? draftOf(shown.restriction, shown.limit);

    // The list read the router again: its answer is the truth, whatever was asked.
    useEffect(() => setLocal({}), [client]);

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
    async function confirmSelf(body: string): Promise<boolean> {
        if (!client.self) return true;
        return confirm({
            title: t("devices.self.title"),
            description: body,
            confirmLabel: t("devices.self.confirm"),
            danger: true
        });
    }

    async function block() {
        const yes = client.self
            ? await confirmSelf(t("devices.self.blockBody"))
            : await confirm({
                  title: t("devices.actions.blockTitle"),
                  description: t("devices.actions.blockBody"),
                  confirmLabel: t("devices.actions.block"),
                  danger: true
              });
        if (yes)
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

    async function fix(fixed: boolean) {
        const send = (allowFiltering: boolean) =>
            actions.fixedClientAction({ routerId, mac: client.mac, fixed, allowFiltering });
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

    const restriction = restrictionOf(draft);
    const limit = limitOf(draft);
    const restrictionChanged =
        restriction.ok && !sameRestriction(restriction.value, shown.restriction);
    const limitChanged = limit.ok && !sameLimit(limit.value, shown.limit);
    const accessReady = restriction.ok && limit.ok && (restrictionChanged || limitChanged);
    const inPolicy = shown.policy !== null;
    const nameChanged = name.trim() !== client.customName;
    const working = busy !== null;
    const spinner = <Loader2 className="size-4 animate-spin" aria-hidden />;

    async function applyAccess() {
        if (!restriction.ok || !limit.ok) return;
        const cutsOff = restriction.value !== null && restriction.value.scope !== "destinations";
        if (restrictionChanged && cutsOff && !(await confirmSelf(t("devices.self.restrictBody"))))
            return;
        if (restrictionChanged) {
            const done = await run(
                "restrict",
                { restriction: restriction.value },
                () =>
                    actions.restrictClientAction({
                        routerId,
                        mac: client.mac,
                        restriction: restriction.value,
                        confirmSelf: client.self
                    }),
                restriction.value ? t("devices.access.applied") : t("devices.access.removed")
            );
            if (!done) return;
        }
        if (limitChanged) {
            const done = await run(
                "limit",
                { limit: limit.value },
                () => actions.limitClientAction({ routerId, mac: client.mac, limit: limit.value }),
                limit.value ? t("devices.actions.limitApplied") : t("devices.actions.limitRemoved")
            );
            if (!done) return;
        }
        setEdited(null);
    }

    async function removeRestriction() {
        const done = await run(
            "restrict",
            { restriction: null },
            () => actions.restrictClientAction({ routerId, mac: client.mac, restriction: null }),
            t("devices.access.removed")
        );
        if (done) setEdited((current) => current && { ...current, scope: "none" });
    }

    async function removeLimit() {
        const done = await run(
            "limit",
            { limit: null },
            () => actions.limitClientAction({ routerId, mac: client.mac, limit: null }),
            t("devices.actions.limitRemoved")
        );
        if (done) setEdited((current) => current && { ...current, down: "", up: "" });
    }

    async function assign(policyId: string | null) {
        const policy = policies.data?.items.find((one) => one.id === policyId) ?? null;
        const cutsOff = policy?.restriction && policy.restriction.scope !== "destinations";
        if (cutsOff && !(await confirmSelf(t("devices.self.restrictBody")))) return;
        await run(
            "policy",
            // Its own restriction and cap stay: a policy adds to them, it never replaces them.
            { policy: policy ? { id: policy.id, name: policy.name } : null },
            () =>
                actions.assignPolicyAction({
                    routerId,
                    mac: client.mac,
                    policyId,
                    confirmSelf: client.self
                }),
            policy ? t("devices.access.policyApplied") : t("devices.access.policyCleared")
        );
    }

    return (
        <section className="flex min-w-0 flex-col gap-4">
            {confirmElement}
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t("devices.actions.title")}
            </h3>
            <form
                className="flex min-w-0 flex-col gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (nameChanged && !working)
                        void run(
                            "name",
                            {},
                            () => actions.renameClientAction({ routerId, mac: client.mac, name }),
                            t("devices.actions.saved")
                        );
                }}
            >
                <Field
                    id="client-name"
                    label={t("devices.actions.name")}
                    hint={t("devices.actions.nameHint")}
                >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <ui.Input
                            id="client-name"
                            className="min-w-40 flex-1"
                            value={name}
                            maxLength={64}
                            placeholder={client.hostName || t("devices.actions.namePlaceholder")}
                            onChange={(event) => setName(event.target.value)}
                        />
                        <ui.Button
                            size="sm"
                            type="submit"
                            disabled={!nameChanged || working}
                            aria-disabled={!nameChanged || working}
                        >
                            {busy === "name" ? spinner : <Save className="size-4" aria-hidden />}
                            {t("devices.actions.save")}
                        </ui.Button>
                    </div>
                </Field>
            </form>

            <div className="flex min-w-0 flex-col gap-2">
                <h4 className="text-sm font-medium">{t("devices.access.title")}</h4>
                <Field
                    id="client-policy"
                    label={t("devices.access.policy")}
                    hint={t("devices.access.policyHint")}
                >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <div className="min-w-40 flex-1">
                            <ui.Select
                                id="client-policy"
                                aria-label={t("devices.access.policy")}
                                value={shown.policy?.id ?? NO_POLICY}
                                disabled={working}
                                onValueChange={(value) =>
                                    void assign(value === NO_POLICY ? null : value)
                                }
                                options={[
                                    { value: NO_POLICY, label: t("devices.access.policyNone") },
                                    ...(policies.data?.items ?? []).map((one) => ({
                                        value: one.id,
                                        label: one.name
                                    })),
                                    // A policy the list has not loaded yet is still named.
                                    ...(shown.policy &&
                                    !policies.data?.items.some((one) => one.id === shown.policy?.id)
                                        ? [{ value: shown.policy.id, label: shown.policy.name }]
                                        : [])
                                ]}
                            />
                        </div>
                        <ui.Button size="sm" variant="outline" onClick={onManagePolicies}>
                            <Users className="size-4" aria-hidden />
                            {t("devices.access.policyManage")}
                        </ui.Button>
                    </div>
                </Field>
                {inPolicy ? (
                    <p className="min-w-0 text-xs text-muted-foreground">
                        {t("devices.access.byPolicy", { name: shown.policy!.name })}
                    </p>
                ) : null}
                <RestrictionFields
                    id="client"
                    draft={draft}
                    onChange={setEdited}
                    disabled={working}
                    limitTitle={t("devices.actions.limitTitle")}
                    limitHint={t("devices.actions.limitHint")}
                />
                {shown.limit ? (
                    <p className="min-w-0 text-xs text-muted-foreground">
                        {t("devices.actions.limitNow", {
                            down: shown.limit.down,
                            up: shown.limit.up
                        })}
                    </p>
                ) : null}
                <>
                    <div className="flex min-w-0 flex-wrap gap-2">
                        <ui.Button
                            size="sm"
                            disabled={working || !accessReady}
                            aria-disabled={working || !accessReady}
                            onClick={() => void applyAccess()}
                        >
                            {busy === "restrict" || busy === "limit" ? (
                                spinner
                            ) : (
                                <Gauge className="size-4" aria-hidden />
                            )}
                            {t("devices.access.apply")}
                        </ui.Button>
                        {shown.restriction ? (
                            <ui.Button
                                size="sm"
                                variant="outline"
                                disabled={working}
                                onClick={() => void removeRestriction()}
                            >
                                {t("devices.access.remove")}
                            </ui.Button>
                        ) : null}
                        {shown.limit ? (
                            <ui.Button
                                size="sm"
                                variant="outline"
                                disabled={working}
                                onClick={() => void removeLimit()}
                            >
                                {t("devices.actions.limitRemove")}
                            </ui.Button>
                        ) : null}
                    </div>
                </>
            </div>

            <div className="flex min-w-0 flex-col gap-1">
                <div className="flex min-w-0 flex-wrap gap-2">
                    {shown.blocked ? (
                        <ui.Button
                            size="sm"
                            variant="outline"
                            disabled={working}
                            onClick={() =>
                                void run(
                                    "block",
                                    { blocked: false },
                                    () =>
                                        actions.blockClientAction({
                                            routerId,
                                            mac: client.mac,
                                            blocked: false
                                        }),
                                    t("devices.actions.unblocked")
                                )
                            }
                        >
                            {busy === "block" ? (
                                spinner
                            ) : (
                                <ShieldCheck className="size-4" aria-hidden />
                            )}
                            {t("devices.actions.unblock")}
                        </ui.Button>
                    ) : (
                        <ui.Button
                            size="sm"
                            variant="outline"
                            disabled={working}
                            onClick={() => void block()}
                        >
                            {busy === "block" ? spinner : <Ban className="size-4" aria-hidden />}
                            {t("devices.actions.block")}
                        </ui.Button>
                    )}
                    <ui.Button
                        size="sm"
                        variant="outline"
                        disabled={working}
                        onClick={() => void fix(!shown.fixed)}
                    >
                        {busy === "fixed" ? spinner : <Pin className="size-4" aria-hidden />}
                        {shown.fixed
                            ? t("devices.actions.fixedRelease")
                            : t("devices.actions.fixedMake")}
                    </ui.Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("devices.actions.fixedHint")}</p>
            </div>
            {working ? (
                <p className="text-xs text-muted-foreground" role="status">
                    {t("devices.actions.working")}
                </p>
            ) : null}
        </section>
    );
}
