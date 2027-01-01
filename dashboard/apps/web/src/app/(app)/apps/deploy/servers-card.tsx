"use client";

/**
 * The servers a service runs on at the same time: which ones, how each is, and which of
 * its addresses lead to all of them.
 */

import * as polls from "./deploy-polls";
import { Plus, Server, X } from "lucide-react";
import type { ProjectApp } from "./deploy-view";
import * as actions from "./server-move-actions";
import { ServerPicker } from "@/components/server-picker";
import { CardSkeleton, SettingsCard } from "./settings-kit";
import { useCallback, useState, useTransition } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import {
    Badge,
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

const EVERY_MS = 15_000;
/** While one is starting or leaving. */
const BUSY_MS = 4_000;

type Reply = Awaited<ReturnType<typeof actions.addServiceServerAction>>;

const TONE = {
    running: "success",
    starting: "neutral",
    updating: "neutral",
    waiting: "neutral",
    leaving: "neutral",
    down: "danger",
    problem: "danger"
} as const;

export function ServersCard({ app, canConfigure }: { app: ProjectApp; canConfigure: boolean }) {
    const t = useTranslations("deployService");
    const locale = useLocale();
    const [busy, setBusy] = useState(false);
    const { data, refresh } = useLiveRead({
        load: useCallback(
            async (signal: AbortSignal) => {
                const answer = await polls.serverMove(app.id, signal);
                setBusy(
                    answer.servers?.servers.some(({ state }) =>
                        ["starting", "updating", "waiting", "leaving"].includes(state)
                    ) === true
                );
                return answer;
            },
            [app.id]
        ),
        cacheKey: `deploy.servers.${app.id}`,
        intervalMs: busy ? BUSY_MS : EVERY_MS
    });
    const [adding, setAdding] = useState(false);
    const [picked, setPicked] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [pending, startTransition] = useTransition();
    useResetOnOpen(adding, () => {
        setPicked(null);
        setError("");
    });

    const view = data?.servers;
    if (!view)
        return data ? null : <CardSkeleton entry="servers" title={t("servers.title")} rows={2} />;

    const several = view.servers.length > 1;
    const named = (how: string) =>
        view.names.filter((name) => name.how === how).map((name) => name.hostname);
    const onlyOne = [
        { say: "servers.onlyOne", names: named("dns") },
        { say: "servers.onlyOneFree", names: named("fixed") }
    ] as const;

    function add() {
        setError("");
        startTransition(async () => {
            const result = await actions
                .addServiceServerAction(app.id, picked ?? "")
                .catch((): Reply => ({ error: t("servers.failed") }));
            if (result.refused) setError(t(`servers.problem.${result.refused}`));
            else if (result.error) setError(result.error);
            else setAdding(false);
            refresh();
        });
    }

    function remove(id: string) {
        setError("");
        startTransition(async () => {
            const result = await actions
                .removeServiceServerAction(app.id, id)
                .catch((): Reply => ({ error: t("servers.failed") }));
            if (result.error) setError(result.error);
            refresh();
        });
    }

    return (
        <SettingsCard
            entry="servers"
            title={t("servers.title")}
            description={t("servers.short")}
            learnMore={t("servers.hint")}
            actions={
                <Button
                    size="sm"
                    variant="outline"
                    disabled={!canConfigure || pending || view.refusal !== null}
                    onClick={() => setAdding(true)}
                >
                    <Plus className="size-4" /> {t("servers.add")}
                </Button>
            }
        >
            <div className="flex min-w-0 flex-col gap-3">
                {view.refusal ? (
                    <p className={settingType.hint}>{t(`servers.problem.${view.refusal}`)}</p>
                ) : null}
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {view.servers.map((server) => {
                        const name = server.name || t("servers.here");
                        return (
                            <li key={server.id ?? "own"} className="flex flex-col gap-1 px-3 py-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    <Server className="size-4 shrink-0 text-muted-foreground" />
                                    <span
                                        className={cn(settingType.body, "min-w-0 flex-1 truncate")}
                                        title={name}
                                    >
                                        {name}
                                    </span>
                                    <Badge variant={TONE[server.state]}>
                                        {t(`servers.state.${server.state}`)}
                                    </Badge>
                                    {server.id && server.state !== "leaving" ? (
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            disabled={!canConfigure || pending}
                                            aria-label={t("servers.remove", { server: name })}
                                            title={t("servers.remove", { server: name })}
                                            onClick={() => remove(server.id!)}
                                        >
                                            <X className="size-4" />
                                        </Button>
                                    ) : null}
                                </div>
                                {server.problem ? (
                                    <p className={cn(settingType.error, "break-words")}>
                                        {t(`servers.problem.${server.problem}`)}
                                        {server.detail ? ` ${server.detail}` : ""}
                                    </p>
                                ) : server.state === "waiting" || server.state === "leaving" ? (
                                    <p className={settingType.hint}>
                                        {t(`servers.about.${server.state}`)}
                                    </p>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
                {several
                    ? onlyOne.map(({ say, names }) =>
                          names.length > 0 ? (
                              <p key={say} className={cn(settingType.hint, "break-words")}>
                                  {t(say, { names: names.join(", ") })}
                              </p>
                          ) : null
                      )
                    : null}
                {view.tookOver ? (
                    <p className={settingType.hint}>
                        {t("servers.tookOver", {
                            from: view.tookOver.from || t("server.move.thisServer"),
                            when: new Date(view.tookOver.at).toLocaleString(locale)
                        })}
                    </p>
                ) : null}
                {error && !adding ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
            </div>
            <Dialog open={adding} onOpenChange={setAdding}>
                <DialogContent aria-describedby={undefined} className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("servers.addTitle")}</DialogTitle>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (picked !== null) add();
                        }}
                    >
                        <ServerPicker
                            value={picked}
                            onValueChange={(id) => setPicked(id || "local")}
                            environmentId={app.environmentId}
                            includeLocal
                            disabled={pending}
                            aria-label={t("servers.addTitle")}
                        />
                        <p className={settingType.hint}>{t("servers.addHint")}</p>
                        {error ? (
                            <p role="alert" className={settingType.error}>
                                {error}
                            </p>
                        ) : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="submit" disabled={picked === null || pending}>
                                {t("servers.add")}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </SettingsCard>
    );
}
