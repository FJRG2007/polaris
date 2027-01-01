"use client";

/**
 * The mirror of Docker Hub the servers download from first, and which of them have it.
 * Shown only to whoever manages the servers.
 */

import * as ui from "@polaris/ui";
import { RotateCw } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { useLiveRead } from "@/components/use-live-resource";
import { useCallback, useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PUBLIC_MIRROR, mirrorSchema, type MirrorView } from "@/lib/registries/mirror-form";
import { chooseMirrorAction, mirrorAction, retryMirrorAction } from "./mirror-actions";

type ServerState = MirrorView["servers"][number]["state"];

const TONE: Record<ServerState, "success" | "warning" | "danger" | "neutral"> = {
    on: "success",
    off: "neutral",
    waiting: "neutral",
    silent: "warning",
    unsupported: "warning",
    refused: "danger"
};

/** While a server is on its way, how often the card looks again. */
const LOOK_AGAIN_MS = 5_000;

export function MirrorCard() {
    const t = useTranslations("deployRegistries");
    const load = useCallback(async () => (await mirrorAction()).view, []);
    const { data, replace, refresh } = useLiveRead<MirrorView | null>({
        load,
        cacheKey: "deploy.registry-mirror"
    });
    const [editing, setEditing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [confirm, confirmDialog] = useConfirm();

    const waiting = data?.servers.some((server) => server.state === "waiting") ?? false;
    useEffect(() => {
        if (!waiting) return;
        const timer = setTimeout(() => void refresh(), LOOK_AGAIN_MS);
        return () => clearTimeout(timer);
    }, [waiting, data, refresh]);

    if (!data) return null;

    const remove = () =>
        confirm({
            title: t("mirror.removeTitle"),
            description: t("mirror.removeText"),
            confirmLabel: t("remove.confirm"),
            danger: true,
            run: async () => {
                setError(null);
                const answer = await chooseMirrorAction(null);
                if (answer.view) replace(answer.view);
                else setError(answer.error ?? t("errors.saveFailed"));
            }
        });

    const retry = () =>
        startTransition(async () => {
            replace((await retryMirrorAction()).view);
        });

    const stuck = data.servers.some(({ state }) => state === "silent" || state === "refused");

    return (
        <section className="flex flex-col gap-3 rounded-lg border border-border/60 p-4">
            <div className="flex flex-wrap items-center gap-3">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
                    <h2 className="text-sm font-medium">{t("mirror.title")}</h2>
                    <p className="text-sm text-muted-foreground">{t("mirror.description")}</p>
                    {data.mirror && (
                        <p className="truncate text-sm" title={data.mirror}>
                            {data.mirror}
                        </p>
                    )}
                </div>
                <div className="ms-auto flex flex-wrap items-center gap-2">
                    {stuck && (
                        <ui.Button variant="ghost" onClick={retry} disabled={pending}>
                            <RotateCw className={ui.cn("size-4", pending && "animate-spin")} />
                            {t("mirror.retry")}
                        </ui.Button>
                    )}
                    {data.mirror && (
                        <ui.Button variant="ghost" onClick={() => void remove()}>
                            {t("remove.button")}
                        </ui.Button>
                    )}
                    <ui.Button variant="secondary" onClick={() => setEditing(true)}>
                        {data.mirror ? t("mirror.change") : t("mirror.choose")}
                    </ui.Button>
                </div>
            </div>
            {error && (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            )}
            {data.servers.length > 0 && (
                <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto overscroll-contain border-t border-border/60 pt-3">
                    {data.servers.map((server) => {
                        const name = server.name ?? t("mirror.thisServer");
                        return (
                            <li key={server.id} className="flex flex-wrap items-center gap-2">
                                <span
                                    className="min-w-0 flex-[1_1_10rem] truncate text-sm"
                                    title={name}
                                >
                                    {name}
                                </span>
                                <ui.Badge variant={TONE[server.state]}>
                                    {t(`mirror.states.${server.state}`)}
                                </ui.Badge>
                            </li>
                        );
                    })}
                </ul>
            )}
            {editing && (
                <MirrorDialog
                    current={data.mirror}
                    onClose={() => setEditing(false)}
                    onSaved={(view) => {
                        setError(null);
                        replace(view);
                        setEditing(false);
                    }}
                />
            )}
            {confirmDialog}
        </section>
    );
}

function MirrorDialog({
    current,
    onClose,
    onSaved
}: {
    current: string | null;
    onClose: () => void;
    onSaved: (view: MirrorView) => void;
}) {
    const t = useTranslations("deployRegistries");
    const [address, setAddress] = useState(current ?? "");
    const [left, setLeft] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const parsed = mirrorSchema.safeParse(address);
    // Said once the field is left: an address half typed is not a wrong one.
    const issue =
        left && address.trim() && !parsed.success
            ? t(`mirror.${parsed.error.issues[0]?.message ?? "invalid"}` as never)
            : null;

    function save() {
        if (!parsed.success) return setLeft(true);
        setError(null);
        startTransition(async () => {
            const answer = await chooseMirrorAction(parsed.data);
            if (answer.view) onSaved(answer.view);
            else setError(answer.error ?? t("errors.saveFailed"));
        });
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-w-lg">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("mirror.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("mirror.dialogText")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm">
                        <span>
                            {t("mirror.address")} <span aria-hidden>*</span>
                        </span>
                        <ui.Input
                            value={address}
                            onChange={(event) => setAddress(event.target.value)}
                            onBlur={() => setLeft(true)}
                            placeholder="https://mirror.example.com"
                            aria-invalid={issue !== null}
                            autoComplete="off"
                            spellCheck={false}
                            autoFocus
                        />
                        {issue && (
                            <span role="alert" className="text-xs text-danger">
                                {issue}
                            </span>
                        )}
                    </label>
                    <div className="flex">
                        <ui.Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setAddress(PUBLIC_MIRROR)}
                        >
                            {t("mirror.usePublic")}
                        </ui.Button>
                    </div>
                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" onClick={onClose}>
                            {t("mirror.cancel")}
                        </ui.Button>
                        <ui.Button
                            type="submit"
                            disabled={pending || !parsed.success || parsed.data === current}
                        >
                            {t("form.save")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
