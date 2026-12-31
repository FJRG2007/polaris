"use client";

/**
 * The machine's ports on addresses of their own: a web address for what it serves, or a
 * public port for anything else, open to whom the reader chooses.
 */

import { useVmT } from "./i18n";
import * as actions from "../actions/machines";
import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useState } from "react";

type Ports = Extract<Awaited<ReturnType<typeof actions.portsAction>>, { ok: true }>["ports"];
type Target = { connectionId: string; name: string };

const POLL_MS = 15_000;

export function PortsTab({ target, running, onError }: { target: Target; running: boolean; onError: (error: string | null) => void }) {
    const t = useVmT();
    const [ports, setPorts] = useState<Ports | null>(null);
    const read = useCallback(async () => {
        const answer = await actions.portsAction(target);
        if (answer.ok) setPorts(answer.ports);
        return answer;
    }, [target.connectionId, target.name]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        void read().then((answer) => !answer.ok && onError(answer.error));
        const timer = window.setInterval(() => document.visibilityState === "visible" && void read(), POLL_MS);
        return () => window.clearInterval(timer);
    }, [read]); // eslint-disable-line react-hooks/exhaustive-deps

    const stop = async (id: string) => {
        const before = ports;
        onError(null);
        setPorts((now) => now && { ...now, shares: now.shares.filter((one) => one.id !== id) });
        const answer = await actions.closePortAction({ ...target, shareId: id });
        const failure = answer.ok ? answer.refused : answer.error;
        if (!failure) return;
        setPorts(before);
        onError(failure);
    };

    if (!ports) return <div className="h-24 animate-pulse rounded-md bg-muted" />;
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-muted-foreground">{t(running ? "ports.description" : "ports.off")}</p>
            <hostUi.machinePorts.MachinePorts
                machine={target.name}
                ports={ports}
                open={async (share) => {
                    const answer = await actions.openPortAction({ ...target, share });
                    const failure = answer.ok ? answer.refused : answer.error;
                    return failure ? { error: failure } : {};
                }}
                onShared={async () => void (await read())}
                onStop={(id) => void stop(id)}
            />
        </div>
    );
}
