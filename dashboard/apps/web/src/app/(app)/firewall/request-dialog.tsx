"use client";

/** One request in full. */

import { grouped } from "./grouped";
import type { ReactNode } from "react";
import { AddressLink } from "./address-link";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useDisplayFormat } from "@/components/display-format";
import type { LoggedRequest } from "@/lib/firewall/request-log";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

/** Refused and failed read apart from a page that was not there. */
export function tone(status: number): string {
    if (status === 403 || status === 429 || status >= 500) return "text-danger";
    if (status >= 400) return "text-warning";
    return "text-muted-foreground";
}

export function RequestDialog({
    request,
    callerIp,
    onPrevious,
    onNext,
    onClose,
    onInspect
}: {
    request: LoggedRequest | null;
    callerIp?: string | null;
    onPrevious: (() => void) | null;
    onNext: (() => void) | null;
    onClose: () => void;
    onInspect: (ip: string) => void;
}) {
    const t = useTranslations("firewall");
    const format = useDisplayFormat();
    const address = request ? `${request.host ?? ""}${request.path}` : "";
    const facts: [string, ReactNode][] = request
        ? [
              [t("requests.at"), format.dateTime(request.time)],
              [
                  t("requests.from"),
                  <span key="from" className="inline-flex flex-wrap items-baseline gap-2">
                      {request.ip === "-" ? (
                          "-"
                      ) : (
                          <AddressLink
                              ip={request.ip}
                              callerIp={callerIp}
                              onInspect={onInspect}
                          />
                      )}
                      {request.country}
                  </span>
              ],
              [
                  t("requests.took"),
                  request.durationMs === null
                      ? "-"
                      : `${grouped(Math.round(request.durationMs))} ms`
              ],
              [
                  t("requests.size"),
                  request.bytes === null ? "-" : `${grouped(request.bytes)} B`
              ],
              [t("requests.referer"), request.referer || "-"],
              [t("requests.agent"), request.userAgent || "-"]
          ]
        : [];

    return (
        <Dialog open={request !== null} onOpenChange={(next) => !next && onClose()}>
            <DialogContent
                className="max-w-2xl"
                onKeyDown={(event) => {
                    const go =
                        event.key === "ArrowUp"
                            ? onPrevious
                            : event.key === "ArrowDown"
                              ? onNext
                              : null;
                    if (!go) return;
                    event.preventDefault();
                    go();
                }}
            >
                {request ? (
                    <div className="flex flex-col gap-4">
                        <DialogHeader className="pe-8">
                            <DialogTitle className="flex items-baseline gap-2 font-mono">
                                <span className={tone(request.status)}>{request.status}</span>
                                {request.method}
                            </DialogTitle>
                            <DialogDescription asChild>
                                <div className="flex items-start gap-2">
                                    <code className="min-w-0 flex-1 break-all text-xs">
                                        {address}
                                    </code>
                                    <CopyButton value={address} label={t("requests.copy")} />
                                </div>
                            </DialogDescription>
                        </DialogHeader>
                        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
                            {facts.map(([name, value]) => (
                                <div key={name} className="contents">
                                    <dt className="text-xs text-muted-foreground sm:pt-0.5">
                                        {name}
                                    </dt>
                                    <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
                                </div>
                            ))}
                        </dl>
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!onPrevious}
                                onClick={() => onPrevious?.()}
                            >
                                <ChevronUp className="size-4" /> {t("requests.previous")}
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!onNext}
                                onClick={() => onNext?.()}
                            >
                                <ChevronDown className="size-4" /> {t("requests.next")}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
