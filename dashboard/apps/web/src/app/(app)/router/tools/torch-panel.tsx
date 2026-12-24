"use client";

/**
 * Torch-lite: the biggest flows on one interface for a few seconds, a table of
 * who talked to whom. Names come from the Clients list when the address is known.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "./probe-fields";
import { Loader2, Play } from "lucide-react";
import { TORCH_SECONDS } from "@/lib/router/tools/shapes";
import type { ProbeSources } from "@/lib/router/tools/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { formatBps, type TorchRow } from "@/lib/router/tools/parse";

function Endpoint({
    address,
    name,
    port
}: {
    address: string;
    name: string | null;
    port: number | null;
}) {
    const text = port === null ? address : `${address}:${port}`;
    return (
        <td className="max-w-56 px-3 py-1.5" title={name ? `${name} (${text})` : text}>
            {name ? <p className="truncate font-medium">{name}</p> : null}
            <p className={name ? "truncate text-xs text-muted-foreground" : "truncate"}>{text}</p>
        </td>
    );
}

export function TorchPanel({
    routerId,
    interfaces
}: {
    routerId: string;
    interfaces: ProbeSources["interfaces"];
}) {
    const t = useTranslations("router");
    const [picked, setPicked] = useState("");
    const [seconds, setSeconds] = useState(String(TORCH_SECONDS.fallback));
    const [rows, setRows] = useState<TorchRow[] | null>(null);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const name = picked || interfaces.find((one) => one.running)?.name || interfaces[0]?.name || "";
    const wanted = Number(seconds);
    const secondsBad =
        !Number.isInteger(wanted) || wanted < TORCH_SECONDS.min || wanted > TORCH_SECONDS.max;

    async function run() {
        if (running || name === "" || secondsBad) return;
        setRunning(true);
        setError(null);
        try {
            const answer = await actions.torchAction({
                routerId,
                interface: name,
                seconds: wanted
            });
            if (answer.error !== undefined) setError(answer.error);
            else setRows(answer.rows);
        } catch {
            setError(t("errors.generic"));
        } finally {
            setRunning(false);
        }
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <Field label={t("tools.interface")} className="w-56">
                    <ui.Select
                        aria-label={t("tools.interface")}
                        value={name}
                        onValueChange={setPicked}
                        searchable
                        options={interfaces.map((one) => ({ value: one.name, label: one.name }))}
                    />
                </Field>
                <Field label={t("tools.torch.seconds")} className="w-24">
                    <ui.Input
                        type="number"
                        min={TORCH_SECONDS.min}
                        max={TORCH_SECONDS.max}
                        value={seconds}
                        onChange={(event) => setSeconds(event.target.value)}
                        aria-label={t("tools.torch.seconds")}
                        aria-invalid={secondsBad}
                    />
                </Field>
                <ui.Button onClick={run} disabled={running || name === "" || secondsBad}>
                    {running ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : (
                        <Play className="size-4" aria-hidden />
                    )}
                    {running ? t("tools.running") : t("tools.run")}
                </ui.Button>
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {rows === null ? (
                <p className="text-sm text-muted-foreground">{t("tools.torch.empty")}</p>
            ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("tools.torch.none")}</p>
            ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                        <thead className="text-xs text-muted-foreground">
                            <tr>
                                {(
                                    [
                                        "source",
                                        "destination",
                                        "protocol",
                                        "sent",
                                        "received"
                                    ] as const
                                ).map((key) => (
                                    <th key={key} className="px-3 py-2 text-start">
                                        {t(`tools.torch.${key}`)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((one, index) => (
                                <tr key={index} className="border-t border-border">
                                    <Endpoint
                                        address={one.src}
                                        name={one.srcName}
                                        port={one.srcPort}
                                    />
                                    <Endpoint
                                        address={one.dst}
                                        name={one.dstName}
                                        port={one.dstPort}
                                    />
                                    <td className="px-3 py-1.5">{one.protocol}</td>
                                    <td className="px-3 py-1.5 tabular-nums">
                                        {formatBps(one.txBps)}
                                    </td>
                                    <td className="px-3 py-1.5 tabular-nums">
                                        {formatBps(one.rxBps)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
