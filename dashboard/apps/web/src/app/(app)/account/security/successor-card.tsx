"use client";

/**
 * The account that takes over this one.
 *
 * A designation rather than a permission, and the card says so plainly: naming
 * somebody here does not let them read your work, open your organizations or
 * sign in as you. What it does is let them end the organizations you own, which
 * is the thing that otherwise cannot happen at all once the only person allowed
 * to do it is gone.
 *
 * The acknowledgment sits above the button rather than behind a checkbox,
 * because the click is the consent and a checkbox next to it is one more thing
 * to tick without reading. It is deliberately unhedged about what this is and is
 * not: somebody arranging their estate is entitled to know that this is not a
 * will and does not outrank one.
 *
 * Both naming and removing ask for the same proof the successor's own powers
 * ask for. Otherwise a session left open on a borrowed laptop could name itself
 * and then use that to delete everything the account owns, and the confirmation
 * on the deleting end would be worth nothing.
 */

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/avatar";
import type { StepUpProofInput } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { StepUpFields } from "@/components/step-up-fields";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { stepUpProofToSend } from "@/lib/step-up-proof-client";
import { Feedback, type SettingLock } from "./setting-card";
import { HeartHandshake, Loader2, Trash2, UserPlus } from "lucide-react";
import { DirectoryPicker, type PickedPerson } from "@/components/directory-picker";
import {
    clearSuccessorAction,
    searchSuccessorsAction,
    setSuccessorAction
} from "./successor-actions";
import { NAME_SUCCESSOR_PURPOSE } from "@/lib/successor-constants";
import {
    Button,
    Card,
    CardBody,
    cn,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

export interface SuccessorPerson {
    userId: string;
    name: string;
    /** Their handle, or their address when they show it to this account. Whom
     *  you named is your business; their address is still theirs. */
    contact: string;
}

/** Which of the two things the dialog is open for. Null is closed. */
type Mode = "set" | "clear" | null;

export function SuccessorCard({
    successor,
    lock
}: {
    successor: SuccessorPerson | null;
    lock?: SettingLock;
}) {
    const [mode, setMode] = useState<Mode>(null);
    const t = useTranslations("accountSecurity");

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                        <h2 className="flex items-center gap-2 text-sm font-medium">
                            <HeartHandshake className="size-4 shrink-0" /> {t("successor.title")}
                        </h2>
                        <p className={settingType.hint}>{t("successor.description")}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {lock ? (
                            <span className={settingType.hint}>{lock.reason}</span>
                        ) : (
                            <>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => setMode("set")}
                                >
                                    <UserPlus className="size-4 shrink-0" />
                                    {successor ? t("view.change") : t("successor.add")}
                                </Button>
                                {successor && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("successor.removeTitle")}
                                        title={t("passkeys.remove")}
                                        onClick={() => setMode("clear")}
                                    >
                                        <Trash2 className="size-4 shrink-0" />
                                    </Button>
                                )}
                            </>
                        )}
                    </div>
                </div>

                {successor ? (
                    <div className="border-border flex items-center gap-3 rounded-md border px-3 py-2">
                        <Avatar person={{ id: successor.userId, name: successor.name }} size={32} />
                        <div className="min-w-0">
                            <p className={cn(settingType.body, "truncate")} title={successor.name}>
                                {successor.name}
                            </p>
                            <p
                                className={cn(settingType.hint, "truncate")}
                                title={successor.contact}
                            >
                                {successor.contact}
                            </p>
                        </div>
                    </div>
                ) : (
                    <p
                        className={cn(
                            settingType.small,
                            "border-border text-muted-foreground rounded-md border border-dashed px-3 py-4 text-center"
                        )}
                    >
                        {t("successor.none")}
                    </p>
                )}
            </CardBody>

            <SuccessorDialog mode={mode} current={successor} onClose={() => setMode(null)} />
        </Card>
    );
}

function SuccessorDialog({
    mode,
    current,
    onClose
}: {
    mode: Mode;
    current: SuccessorPerson | null;
    onClose: () => void;
}) {
    const router = useRouter();
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const [picked, setPicked] = useState<readonly PickedPerson[]>([]);
    const [proof, setProof] = useState<StepUpProofInput | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    // What was typed when each offered account came back: the server runs that
    // search again on the add and the account must be among what it offers.
    const foundBy = useRef(new Map<string, string>());

    const open = mode !== null;
    useResetOnOpen(open, () => {
        setPicked([]);
        foundBy.current.clear();
        setProof(null);
        setError("");
    });
    const clearing = mode === "clear";
    // Naming waits for somebody else to be picked from the search; removing
    // has nobody to pick.
    const person = picked[0] ?? null;
    const ready = proof !== null && (clearing || person !== null);
    const reason =
        clearing || ready ? "" : person ? t("successor.needCode") : t("successor.needPerson");

    // Stable, because the picker searches again whenever this changes.
    const search = useCallback(
        async (query: string) => {
            try {
                const { results, error } = await searchSuccessorsAction(query);
                for (const one of results) foundBy.current.set(one.id, query);
                setError(error ?? "");
                return { results };
            } catch {
                setError(t("successor.lookup.failed"));
                return { results: [] };
            }
        },
        [t]
    );
    const label = clearing
        ? t("passkeys.remove")
        : current
          ? t("successor.change")
          : t("successor.add");

    const close = () => {
        setPicked([]);
        foundBy.current.clear();
        setProof(null);
        setError("");
        onClose();
    };

    const submit = async () => {
        if (busy) return;
        if (!ready || !proof) {
            if (reason) setError(reason);
            return;
        }
        setBusy(true);
        setProtecting(false);
        setError("");
        const sent = await stepUpProofToSend(proof, () => setProtecting(true));
        const result = clearing
            ? await clearSuccessorAction({ proof: sent })
            : await setSuccessorAction({
                  identifier: person ? (foundBy.current.get(person.id) ?? "") : "",
                  userId: person?.id ?? "",
                  proof: sent
              });
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        close();
        router.refresh();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && close()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>
                        {clearing
                            ? t("successor.removeTitle")
                            : current
                              ? t("successor.changeTitle")
                              : t("successor.addTitle")}
                    </DialogTitle>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    {clearing ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>
                            {t("successor.removeBody", { name: current?.name ?? "" })}
                        </p>
                    ) : (
                        <div className="flex flex-col gap-1">
                            <p className={settingType.hint}>{t("successor.search")}</p>
                            <DirectoryPicker
                                mode="multiple"
                                picked={picked}
                                max={1}
                                exclude={current ? [current.userId] : []}
                                label={t("successor.search")}
                                search={search}
                                onChange={(next) => {
                                    setPicked(next);
                                    setProof(null);
                                    setError("");
                                }}
                            />
                        </div>
                    )}

                    {(clearing || person) && (
                        <StepUpFields
                            key={person?.id ?? "clear"}
                            open={open}
                            purpose={
                                clearing ? "account-successor" : NAME_SUCCESSOR_PURPOSE + person?.id
                            }
                            onChange={setProof}
                            autoSubmit
                        />
                    )}

                    {!clearing && person && (
                        <p className={settingType.hint}>{t("successor.consent")}</p>
                    )}

                    {reason && (
                        <p id="successor-reason" className={settingType.hint}>
                            {reason}
                        </p>
                    )}

                    <Feedback error={error} />

                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={close} disabled={busy}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            variant={clearing ? "danger" : "primary"}
                            disabled={busy}
                            aria-disabled={!ready || undefined}
                            aria-describedby={reason ? "successor-reason" : undefined}
                        >
                            {busy && <Loader2 className="size-4 shrink-0 animate-spin" />}
                            {busy ? (
                                <SlowSubmitLabel busyLabel={label} protecting={protecting} />
                            ) : (
                                label
                            )}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
