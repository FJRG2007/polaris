"use client";

/**
 * Every request the edge answered, whichever service or site it was for. A row opens
 * the whole request, and the arrow keys walk from one to the next.
 */

import { grouped } from "./grouped";
import * as polls from "./firewall-polls";
import { RefreshCw, Rows3 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { RequestDialog, tone } from "./request-dialog";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    REQUEST_METHODS,
    REQUEST_OUTCOMES,
    type LoggedRequest,
    type RequestMethod,
    type RequestOutcome,
    type RequestPage
} from "@/lib/firewall/request-log";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Input,
    Select,
    Skeleton
} from "@polaris/ui";

export function RequestLog({
    hours,
    callerIp,
    onInspect
}: {
    hours: number;
    callerIp?: string | null;
    onInspect: (ip: string) => void;
}) {
    const t = useTranslations("firewall");
    const format = useDisplayFormat();
    const [typed, setTyped] = useState("");
    const [text, setText] = useState("");
    const [method, setMethod] = useState<RequestMethod>("all");
    const [outcome, setOutcome] = useState<RequestOutcome>("all");
    const [page, setPage] = useState<RequestPage | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [revision, setRevision] = useState(0);
    const [open, setOpen] = useState<number | null>(null);
    /** The question on screen; an answer to an older one is dropped. */
    const asked = useRef(0);

    useEffect(() => {
        const timer = setTimeout(() => setText(typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed]);

    const read = (cursor: string | null, before: readonly LoggedRequest[]) => {
        const turn = ++asked.current;
        setLoading(true);
        void polls
            .edgeRequests({ hours, text, method, outcome, cursor })
            .catch(() => ({ page: undefined, error: t("requests.failed") }))
            .then((result) => {
                if (turn !== asked.current) return;
                setLoading(false);
                setError(result.error ?? null);
                if (result.page)
                    setPage({ ...result.page, requests: [...before, ...result.page.requests] });
            });
    };

    useEffect(() => {
        setOpen(null);
        read(null, []);
        return () => {
            asked.current += 1;
        };
        // `read` is this render's: it asks with the values listed here.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hours, text, method, outcome, revision]);

    const requests = page?.requests ?? [];
    const shown = open === null ? null : (requests[open] ?? null);
    const narrowed = text !== "" || method !== "all" || outcome !== "all";

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                    <Rows3 className="size-4 text-muted-foreground" />
                    {t("requests.title")}
                </CardTitle>
                <button
                    type="button"
                    onClick={() => setRevision((value) => value + 1)}
                    aria-label={t("panels.refresh")}
                    title={t("panels.refresh")}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap gap-2">
                    <Input
                        value={typed}
                        maxLength={200}
                        spellCheck={false}
                        autoCapitalize="none"
                        aria-label={t("requests.search")}
                        placeholder={t("requests.search")}
                        className="min-w-0 flex-1 basis-56"
                        onChange={(event) => setTyped(event.target.value)}
                    />
                    <Select
                        value={method}
                        className="w-36"
                        aria-label={t("requests.method")}
                        onValueChange={(value) => setMethod(value as RequestMethod)}
                        options={REQUEST_METHODS.map((value) => ({
                            value,
                            label: value === "all" ? t("requests.anyMethod") : value
                        }))}
                    />
                    <Select
                        value={outcome}
                        className="w-40"
                        aria-label={t("requests.outcome")}
                        onValueChange={(value) => setOutcome(value as RequestOutcome)}
                        options={REQUEST_OUTCOMES.map((value) => ({
                            value,
                            label:
                                value === "all" || value === "refused" || value === "slow"
                                    ? t(`requests.outcomes.${value}`)
                                    : value
                        }))}
                    />
                </div>

                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                {!page ? (
                    error ? null : (
                        <Skeleton className="h-64 w-full" />
                    )
                ) : requests.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                        {t(narrowed ? "requests.noMatch" : "panels.noTraffic")}
                    </p>
                ) : (
                    <ul className="divide-y divide-border rounded-md border border-border">
                        {requests.map((request, index) => (
                            <li key={`${request.time}-${index}`}>
                                <button
                                    type="button"
                                    onClick={() => setOpen(index)}
                                    className="flex w-full min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2 text-start text-xs transition-colors hover:bg-muted/60"
                                >
                                    <span
                                        className={`w-8 shrink-0 font-mono tabular-nums ${tone(request.status)}`}
                                    >
                                        {request.status}
                                    </span>
                                    <span className="w-14 shrink-0 font-mono">
                                        {request.method}
                                    </span>
                                    <span
                                        className="min-w-0 flex-1 truncate font-mono"
                                        title={`${request.host ?? ""}${request.path}`}
                                    >
                                        <span className="text-muted-foreground">
                                            {request.host}
                                        </span>
                                        {request.path}
                                    </span>
                                    <span className="flex shrink-0 basis-full flex-wrap gap-x-3 text-muted-foreground sm:basis-auto">
                                        <span className="font-mono">{request.ip}</span>
                                        {request.durationMs === null ? null : (
                                            <span className="tabular-nums">
                                                {grouped(Math.round(request.durationMs))} ms
                                            </span>
                                        )}
                                        <span className="ms-auto tabular-nums">
                                            {format.dateTime(request.time)}
                                        </span>
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                {page?.next ? (
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="self-center"
                        disabled={loading}
                        onClick={() => read(page.next, requests)}
                    >
                        {t("requests.more")}
                    </Button>
                ) : null}
            </CardBody>

            <RequestDialog
                request={shown}
                callerIp={callerIp}
                onPrevious={open !== null && open > 0 ? () => setOpen(open - 1) : null}
                onNext={
                    open !== null && open < requests.length - 1 ? () => setOpen(open + 1) : null
                }
                onClose={() => setOpen(null)}
                onInspect={(ip) => {
                    setOpen(null);
                    onInspect(ip);
                }}
            />
        </Card>
    );
}
