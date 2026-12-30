"use client";

/**
 * A real-time game on the reader's TV: a room is opened, the TV shows it, and
 * phones join it with its code as controllers. And what the TV itself draws.
 */

import { LivePlay } from "./play";
import { Tv } from "lucide-react";
import { RoomPanel } from "./room";
import { call } from "../party/api";
import { useArcadeT } from "../i18n";
import { useLiveRules } from "./options";
import { remoteSession } from "./session";
import { hostUi } from "@polaris/app-host/client";
import type { LiveKind } from "../../lib/live/types";
import { useCallback, useMemo, useState } from "react";
import type { HouseRules } from "../../lib/party/rules/options";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

export function LiveTv({
    gameId,
    kind,
    rules,
    size,
    compact
}: {
    gameId: string;
    kind: LiveKind;
    rules: HouseRules;
    size?: "sm";
    /** The icon alone, as a library card draws it. */
    compact?: boolean;
}) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    const [code, setCode] = useState<string | null>(null);
    const CastPanel = hostUi.castPanel.CastPanel;
    const name = t(`games.${gameId}.name` as never);
    const source = useMemo(() => ({ kind: "game" as const, gameId }), [gameId]);
    const onSession = useCallback(() => undefined, []);
    const prepare = async () => {
        const answer = await call<{ code: string; screen: string }>("live", "POST", {
            kind,
            rules
        });
        if (!answer.ok) return null;
        setCode(answer.data.code);
        return { ...source, match: { code: answer.data.code, token: answer.data.screen } };
    };
    return (
        <>
            <Button
                size={size}
                variant={compact ? "ghost" : "outline"}
                aria-label={compact ? t("tv.button") : undefined}
                title={compact ? t("tv.button") : undefined}
                onClick={() => setOpen(true)}
            >
                <Tv className="h-4 w-4" aria-hidden />
                {!compact && t("tv.button")}
            </Button>
            {open && (
                <Dialog open onOpenChange={setOpen}>
                    <DialogContent className="flex max-h-[85vh] max-w-lg flex-col gap-4 overflow-y-auto overscroll-contain">
                        <DialogHeader>
                            <DialogTitle className="break-words">{name}</DialogTitle>
                            <DialogDescription>{t("live.tvIntro")}</DialogDescription>
                        </DialogHeader>
                        <CastPanel
                            source={source}
                            title={name}
                            prepare={prepare}
                            onSession={onSession}
                        />
                        {code && <RoomPanel gameId={gameId} code={code} owner />}
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}

/** The same from the library's card, by the rules last chosen on this device. */
export function LiveTvCard({ gameId, kind }: { gameId: string; kind: LiveKind }) {
    const [rules] = useLiveRules(kind);
    return <LiveTv gameId={gameId} kind={kind} rules={rules} size="sm" compact />;
}

/** The TV's own picture: the room, watched, with its code on it. */
export function LiveTvScreen({
    kind,
    code,
    token
}: {
    kind: LiveKind;
    code: string;
    token: string;
}) {
    const t = useArcadeT();
    const session = useMemo(() => remoteSession(code, token), [code, token]);
    return (
        <>
            <p className="text-center text-2xl font-bold tabular-nums">
                {t("live.tvCode", { code: `${code.slice(0, 3)} ${code.slice(3)}` })}
            </p>
            <LivePlay kind={kind} session={session} watching />
        </>
    );
}
