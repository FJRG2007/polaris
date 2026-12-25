"use client";

/**
 * Connecting a hypervisor, two ways and no terminal on Polaris's side: one of
 * the reader's enrolled servers (Polaris installs Incus there when asked), or
 * an Incus somebody already runs, with a trust token made on it.
 */

import { useVmT } from "./i18n";
import { useEffect, useState } from "react";
import * as actions from "../actions/machines";
import type { ConnectionView } from "../lib/service";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Select, Switch, Textarea } from "@polaris/ui";

type Way = "server" | "token";

export function ConnectDialog({ onClose, onConnected }: { onClose: () => void; onConnected: (connection: ConnectionView) => void | Promise<void> }) {
    const t = useVmT();
    const [way, setWay] = useState<Way>("server");
    const [name, setName] = useState("");
    const [servers, setServers] = useState<{ id: string; name: string; sudo: boolean }[] | null>(null);
    const [hostId, setHostId] = useState("");
    const [install, setInstall] = useState(true);
    const [token, setToken] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [working, setWorking] = useState(false);

    useEffect(() => {
        void actions.serversAction().then((answer) => {
            if (!answer.ok) return setError(answer.error);
            setServers(answer.servers);
            setHostId((current) => current || (answer.servers[0]?.id ?? ""));
        });
    }, []);

    const server = servers?.find((one) => one.id === hostId);
    const trimmed = name.trim();
    const ready = trimmed.length > 0 && trimmed.length <= 60 && (way === "server" ? Boolean(server?.sudo) : token.trim().length >= 20);

    const submit = async () => {
        if (!ready || working) return;
        setWorking(true);
        setError(null);
        const answer =
            way === "server"
                ? await actions.connectServerAction({ name: trimmed, hostId, install })
                : await actions.connectTokenAction({ name: trimmed, token: token.trim() });
        setWorking(false);
        if (!answer.ok) return setError(answer.error);
        await onConnected(answer.connection);
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !working && onClose()}>
            <DialogContent className="w-[min(36rem,calc(100vw-2rem))] max-w-none">
                <DialogHeader>
                    <DialogTitle>{t("connect.title")}</DialogTitle>
                    <DialogDescription>{t("connect.description")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <div role="radiogroup" aria-label={t("connect.way")} className="grid grid-cols-2 gap-2">
                        {(["server", "token"] as const).map((one) => (
                            <Button key={one} type="button" role="radio" aria-checked={way === one} variant={way === one ? "secondary" : "outline"} onClick={() => setWay(one)}>
                                <span className="truncate">{t(`connect.${one}`)}</span>
                            </Button>
                        ))}
                    </div>
                    <label className="flex flex-col gap-1 text-sm">
                        <span>
                            {t("connect.name")} <span aria-hidden>*</span>
                        </span>
                        <Input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} placeholder={t("connect.namePlaceholder")} />
                    </label>
                    {way === "server" ? (
                        servers !== null && servers.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("connect.noServers")}</p>
                        ) : (
                            <>
                                <label className="flex flex-col gap-1 text-sm">
                                    <span>{t("connect.server")}</span>
                                    <Select
                                        value={hostId}
                                        onValueChange={setHostId}
                                        disabled={servers === null}
                                        options={(servers ?? []).map((one) => ({ value: one.id, label: one.name }))}
                                        aria-label={t("connect.server")}
                                    />
                                </label>
                                {server && !server.sudo && <p className="text-sm text-warning-ink">{t("connect.needsSudo")}</p>}
                                <div className="flex items-start justify-between gap-3 text-sm">
                                    <div className="min-w-0">
                                        <p>{t("connect.install")}</p>
                                        <p className="text-muted-foreground">{t("connect.installHint")}</p>
                                    </div>
                                    <Switch checked={install} onChange={setInstall} aria-label={t("connect.install")} />
                                </div>
                            </>
                        )
                    ) : (
                        <label className="flex flex-col gap-1 text-sm">
                            <span>
                                {t("connect.token")} <span aria-hidden>*</span>
                            </span>
                            <Textarea value={token} rows={4} spellCheck={false} onChange={(event) => setToken(event.target.value)} />
                            <span className="text-muted-foreground">{t("connect.tokenHint")}</span>
                            {/* i18n-ignore: the command itself */}
                            <code className="w-fit rounded bg-muted px-2 py-1 text-xs">incus config trust add polaris</code>
                        </label>
                    )}
                    {error && (
                        <p role="alert" className="text-sm text-danger-ink">
                            {error}
                        </p>
                    )}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={working}>
                        {t("cancel")}
                    </Button>
                    <Button onClick={() => void submit()} aria-disabled={!ready || working} disabled={working}>
                        {working ? t(way === "server" && install ? "connect.installing" : "connect.working") : t("connect.submit")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
