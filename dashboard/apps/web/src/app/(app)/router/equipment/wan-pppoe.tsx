"use client";

/** The pieces of the internet lines panel that belong to PPPoE and to the open ports. */

import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PppoeSettings, RouterWanLine, WanPlan } from "@/lib/router/equipment/wan";
import { externalPorts, MAX_ROS_FORWARDS, type RosForward } from "@/lib/router/equipment/forwards";

const EMPTY: PppoeSettings = { username: "", service: null, mtu: null, mru: null };

/** The sign-in of a PPPoE line: user, and a password that is kept once typed. */
export function PppoeFields({
    line,
    kept,
    password,
    error,
    onPassword,
    onChange
}: {
    line: RouterWanLine;
    /** A password is already stored for this line. */
    kept: boolean;
    password: string;
    error: string | null;
    onPassword: (value: string) => void;
    onChange: (pppoe: PppoeSettings) => void;
}) {
    const t = useTranslations("router");
    const pppoe = line.pppoe ?? EMPTY;
    return (
        <>
            <Field id={`wan-user-${line.id}`} label={`${t("lineUser")} *`} error={error}>
                <ui.Input
                    id={`wan-user-${line.id}`}
                    autoComplete="off"
                    maxLength={128}
                    value={pppoe.username}
                    onChange={(event) => onChange({ ...pppoe, username: event.target.value })}
                />
            </Field>
            <Field
                id={`wan-secret-${line.id}`}
                label={kept ? t("linePassword") : `${t("linePassword")} *`}
            >
                {/* enigma:allow-no-breach-check enigma:allow-identity-password - the provider's own, not one chosen here */}
                <ui.Input
                    id={`wan-secret-${line.id}`}
                    type="password"
                    autoComplete="new-password"
                    maxLength={128}
                    placeholder={kept ? t("equipment.pppoePasswordKept") : undefined}
                    value={password}
                    onChange={(event) => onPassword(event.target.value)}
                />
            </Field>
        </>
    );
}

/** Service name and packet sizes, under Advanced. */
export function PppoeAdvanced({
    line,
    error,
    onChange
}: {
    line: RouterWanLine;
    error: string | null;
    onChange: (pppoe: PppoeSettings) => void;
}) {
    const t = useTranslations("router");
    const pppoe = line.pppoe ?? EMPTY;
    return (
        <>
            <Field
                id={`wan-service-${line.id}`}
                label={t("equipment.pppoeService")}
                hint={t("equipment.pppoeServiceHint")}
            >
                <ui.Input
                    id={`wan-service-${line.id}`}
                    maxLength={64}
                    value={pppoe.service ?? ""}
                    onChange={(event) =>
                        onChange({ ...pppoe, service: event.target.value || null })
                    }
                />
            </Field>
            {(["mtu", "mru"] as const).map((size) => (
                <Field
                    key={size}
                    id={`wan-${size}-${line.id}`}
                    label={size.toUpperCase()}
                    error={error}
                    hint={t("equipment.pppoeSizeHint")}
                >
                    <ui.Input
                        id={`wan-${size}-${line.id}`}
                        className="font-mono"
                        inputMode="numeric"
                        value={pppoe[size] === null ? "" : String(pppoe[size])}
                        onChange={(event) =>
                            onChange({
                                ...pppoe,
                                [size]: Number(event.target.value.replace(/\D/g, "")) || null
                            })
                        }
                    />
                </Field>
            ))}
        </>
    );
}

/** The ports open from the internet, with the hairpin switch. */
export function ForwardsList({
    plan,
    onEdit,
    onChange
}: {
    plan: WanPlan;
    onEdit: (forward: RosForward | "new") => void;
    onChange: (forwards: RosForward[], hairpin?: boolean) => void;
}) {
    const t = useTranslations("router");
    return (
        <div className="flex min-w-0 flex-col gap-2 pt-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">{t("forwards")}</h3>
                <ui.Button
                    className="ms-auto"
                    size="sm"
                    variant="outline"
                    aria-disabled={plan.forwards.length >= MAX_ROS_FORWARDS}
                    onClick={() => plan.forwards.length < MAX_ROS_FORWARDS && onEdit("new")}
                >
                    <Plus className="size-4" aria-hidden />
                    {t("addForward")}
                </ui.Button>
            </div>
            {plan.forwards.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("noForwards")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                    {plan.forwards.map((forward) => (
                        <li
                            key={forward.id}
                            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 p-2 text-sm"
                        >
                            <span className="uppercase">{forward.protocol}</span>
                            <span className="font-mono">{externalPorts(forward)}</span>
                            <span className="min-w-0 truncate font-mono">
                                {forward.address}:{forward.toPort}
                            </span>
                            <span className="min-w-0 truncate text-xs text-muted-foreground">
                                {plan.lines.find((one) => one.id === forward.wan)?.name ??
                                    t("equipment.forwardEveryLine")}
                            </span>
                            <div className="ms-auto flex shrink-0 gap-1">
                                <ui.Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("edit")}
                                    title={t("edit")}
                                    onClick={() => onEdit(forward)}
                                >
                                    <Pencil className="size-4" aria-hidden />
                                </ui.Button>
                                <ui.Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("remove")}
                                    title={t("remove")}
                                    onClick={() =>
                                        onChange(
                                            plan.forwards.filter((one) => one.id !== forward.id)
                                        )
                                    }
                                >
                                    <Trash2 className="size-4" aria-hidden />
                                </ui.Button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {plan.forwards.length > 0 ? (
                <label className="flex min-w-0 items-center gap-2 text-sm">
                    <ui.Checkbox
                        checked={plan.hairpin}
                        onChange={(event) => onChange(plan.forwards, event.target.checked)}
                    />
                    <span className="min-w-0">
                        {t("equipment.hairpin")}
                        <span className="block text-xs text-muted-foreground">
                            {t("equipment.hairpinHint")}
                        </span>
                    </span>
                </label>
            ) : null}
        </div>
    );
}
