"use client";

/**
 * End-to-end encrypted chat's rollout on this instance (lib/chat/e2ee/pilot.ts):
 * off, or tested in the chats an admin chooses from each chat's details, with
 * the chats under test listed here, in Chat's settings. Everyone gets it with
 * a release, not here.
 */

import { useDisplayFormat } from "@/components/display-format";
import { useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PilotChat, PilotOverview } from "@/lib/chat/e2ee/pilot";
import { rollBackChatMigrationAction } from "@/app/(app)/admin/security/chat-migration-actions";
import { removePilotChatAction, setChatE2eeModeAction } from "./e2ee-pilot-actions";
import { Button, Card, CardBody, SegmentedControl, cn, settingType, useToast, removingRow } from "@polaris/ui";

type Mode = "off" | "pilot";

export function ChatE2eePilotCard({ overview }: { overview: PilotOverview }) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("admin");
    const toast = useToast();
    const [confirm, confirmElement] = useConfirm();
    const [state, setState] = useState(overview.state);
    const [chats, setChats] = useState(overview.chats);
    const [busy, setBusy] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    const label = (row: PilotChat) => (row.name ? (row.space ? `${row.space} / ${row.name}` : row.name) : t("chat.e2ee.direct"));
    const status = (row: PilotChat) =>
        row.migration === "rolledBack"
            ? t("chat.e2ee.stateRolledBack")
            : row.sealed
              ? t("chat.e2ee.stateSealed")
              : row.migration === "failed"
                ? t("chat.e2ee.stateFailed")
                : t("chat.e2ee.stateWaiting");

    const choose = async (mode: Mode) => {
        if (mode === (state === "pilot" ? "pilot" : "off")) return;
        const ok = await confirm(
            mode === "pilot"
                ? { title: t("chat.e2ee.pilotTitle"), description: t("chat.e2ee.pilotBody"), confirmLabel: t("chat.e2ee.pilotConfirm") }
                : { title: t("chat.e2ee.offTitle"), description: t("chat.e2ee.offBody"), confirmLabel: t("chat.e2ee.offConfirm"), danger: true }
        );
        if (!ok) return;
        const before = state;
        setState(mode === "pilot" ? "pilot" : "off");
        startTransition(async () => {
            const outcome = await setChatE2eeModeAction(mode);
            if ("error" in outcome) {
                setState(before);
                toast.show({ title: outcome.error });
                return;
            }
            setState(outcome.state);
        });
    };

    const remove = (row: PilotChat) => {
        setBusy(row.channelId);
        startTransition(async () => {
            const outcome = await removePilotChatAction(row.channelId);
            setBusy(null);
            if ("error" in outcome) {
                toast.show({ title: outcome.error });
            }
            setChats((all) => all.filter((r) => r.channelId !== row.channelId));
        });
    };

    const rollBack = async (row: PilotChat) => {
        const ok = await confirm({
            title: t("chat.e2ee.rollBackTitle"),
            description: t("chat.e2ee.rollBackBody"),
            confirmLabel: t("security.chatMigration.rollBack"),
            danger: true
        });
        if (!ok) return;
        setBusy(row.channelId);
        startTransition(async () => {
            const outcome = await rollBackChatMigrationAction(row.channelId);
            setBusy(null);
            if ("error" in outcome) return toast.show({ title: outcome.error });
            setChats((all) => all.map((r) => (r.channelId === row.channelId ? { ...r, migration: "rolledBack", canRollBack: false } : r)));
            toast.show({ title: t("security.chatMigration.rolledBack", { count: outcome.restored, shown: outcome.restored.toLocaleString(numberLocale) }) });
        });
    };

    const fixed = overview.envSet || state === "on";
    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                    <h2 className="text-sm font-medium">{t("chat.e2ee.title")}</h2>
                    <p className={settingType.hint}>{t("chat.e2ee.hint")}</p>
                </div>
                {fixed ? (
                    <p className={settingType.small}>{t(state === "on" ? "chat.e2ee.fixedOn" : "chat.e2ee.fixedHeld")}</p>
                ) : (
                    <SegmentedControl
                        className="self-start"
                        aria-label={t("chat.e2ee.title")}
                        value={state === "pilot" ? "pilot" : "off"}
                        onValueChange={(next) => void choose(next as Mode)}
                        options={[
                            { value: "off", label: t("chat.e2ee.off"), disabled: pending },
                            { value: "pilot", label: t("chat.e2ee.pilot"), disabled: pending }
                        ]}
                    />
                )}
                {state === "held" && !overview.envSet ? <p className={cn(settingType.small, "text-warning")}>{t("chat.e2ee.heldNote")}</p> : null}
                {state === "pilot" || (state === "held" && chats.length) ? (
                    <div className="flex flex-col gap-2">
                        {state === "pilot" ? <p className={settingType.hint}>{t("chat.e2ee.howToChoose")}</p> : null}
                        {overview.waitingOnBackup ? <p className={cn(settingType.small, "text-warning")}>{t("chat.e2ee.waitingOnBackup")}</p> : null}
                        {chats.length ? (
                            <ul className="flex flex-col divide-y divide-border">
                                {chats.map((row) => (
                                    <li
                                        key={row.channelId}
                                        inert={busy === row.channelId || undefined}
                                        className={cn(
                                            "flex items-center gap-3 py-2",
                                            busy === row.channelId && removingRow
                                        )}
                                    >
                                        <div className="flex min-w-0 flex-1 flex-col">
                                            <span className={cn(settingType.body, "truncate")} title={label(row)}>
                                                {label(row)}
                                            </span>
                                            <span className={cn(settingType.hint, "truncate")}>{status(row)}</span>
                                        </div>
                                        {row.canRollBack ? (
                                            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void rollBack(row)}>
                                                {t("security.chatMigration.rollBack")}
                                            </Button>
                                        ) : null}
                                        {!row.sealed && state === "pilot" ? (
                                            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => remove(row)}>
                                                {t("chat.e2ee.remove")}
                                            </Button>
                                        ) : null}
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className={settingType.small}>{t("chat.e2ee.empty")}</p>
                        )}
                    </div>
                ) : null}
            </CardBody>
            {confirmElement}
        </Card>
    );
}
