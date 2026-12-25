"use client";

/** A match held by the server: its view arrives over a stream, actions go back. */

import { call } from "./api";
import { useArcadeT } from "../i18n";
import type { Failure } from "./api";
import { Button, Skeleton } from "@polaris/ui";
import { MatchBoard } from "./match-view";
import { useEffect, useState } from "react";
import type { Action } from "../../lib/party/schema";
import type { MatchView } from "../../lib/party/engine";
import type { PartyEvent } from "../../lib/party/match-store";

type Link = "live" | "reconnecting" | "closed";

export function RemoteMatch({
    code,
    token,
    onClosed
}: {
    code: string;
    token: string;
    /** The seat is gone: the match ended, or this player was removed. */
    onClosed?: () => void;
}) {
    const t = useArcadeT();
    const [view, setView] = useState<MatchView | null>(null);
    const [link, setLink] = useState<Link>("live");
    const [error, setError] = useState<Failure | null>(null);

    useEffect(() => {
        const source = new EventSource(`/api/arcade/party/${code}/stream?token=${token}`);
        const gone = () => {
            source.close();
            setLink("closed");
            onClosed?.();
        };
        source.onmessage = (message) => {
            const event = JSON.parse(message.data) as PartyEvent;
            if (event.type === "closed") return gone();
            setLink("live");
            setView(event.view);
        };
        source.onerror = () => {
            // A refused stream is not retried by the browser; a dropped one is
            if (source.readyState === EventSource.CLOSED) gone();
            else setLink("reconnecting");
        };
        return () => source.close();
    }, [code, token, onClosed]);

    const send = (action: Action) => {
        setError(null);
        void call(`party/${code}/act`, "POST", { token, action }).then((answer) => {
            if (!answer.ok) setError(answer.error);
        });
    };

    if (link === "closed")
        return (
            <div className="flex flex-col items-center gap-4 py-12 text-center">
                <p>{t("party.closed")}</p>
                {onClosed && (
                    // A full load: the page it is on is the one it leads to
                    <Button asChild variant="outline">
                        <a href="/play">{t("party.joinWithCode")}</a>
                    </Button>
                )}
            </div>
        );
    if (!view) return <Skeleton className="mx-auto h-64 w-full max-w-md" />;
    return (
        <div className="flex w-full min-w-0 flex-col gap-3">
            <div role="status" className="text-center text-sm text-muted-foreground">
                {link === "reconnecting" && t("party.reconnecting")}
                {error && t(`party.errors.${error}`)}
            </div>
            <MatchBoard view={view} send={send} code={code} />
        </div>
    );
}
