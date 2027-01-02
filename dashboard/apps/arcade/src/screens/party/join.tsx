"use client";

/** A phone joining by code: a nickname, then the game. */

import { useArcadeT } from "../i18n";
import { call, type Failure } from "./api";
import { Button, Input } from "@polaris/ui";
import { Gamepad2, LogOut } from "lucide-react";
import { GameStage } from "../kit/stage";
import { KitStyles } from "../kit/styles";
import { ACCENTS } from "../kit/palette";
import { RemoteMatch } from "./remote-match";
import { useGameInput } from "./use-game-input";
import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { codeSchema, nicknameSchema } from "../../lib/party/schema";

const seatKey = (code: string) => `polaris.arcade.seat.${code}`;

/** Off to sign in, coming back to this game. */
function signIn(back: string): void {
    window.location.replace(`/oauth/login?redirect=${encodeURIComponent(back)}`);
}

/** What the server says about a match before anyone takes a seat. */
interface Welcome {
    readonly signIn: boolean;
    readonly name?: string | null;
    readonly token?: string;
}

export function JoinScreen({ code: given }: { code: string }) {
    const t = useArcadeT();
    const root = useRef<HTMLElement>(null);
    useGameInput(root);
    const [typed, setTyped] = useState(given);
    const [name, setName] = useState("");
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [seat, setSeat] = useState<{ code: string; token: string } | null>(null);
    const [error, setError] = useState<Failure | null>(null);
    const [busy, setBusy] = useState(false);
    /** The seat is gone, and the screen says so. */
    const [ended, setEnded] = useState(false);
    const code = codeSchema.safeParse(typed);
    const nickname = nicknameSchema.safeParse(name);
    const ready = code.success && nickname.success && !busy;

    // A reload, a closed tab or a restarted phone takes its seat back; a match that needs an account goes
    // straight to signing in, before anything is typed
    useEffect(() => {
        const parsed = codeSchema.safeParse(given);
        if (!parsed.success) return;
        const token = localStorage.getItem(seatKey(parsed.data));
        if (token) return setSeat({ code: parsed.data, token });
        let live = true;
        void call<Welcome>(`party/${parsed.data}/join`, "GET").then(
            (answer) => {
                if (!live || !answer.ok) return;
                if (answer.data.signIn) return signIn(`/play/${parsed.data}`);
                // Their account already holds a seat, taken on this or another device
                if (answer.data.token)
                    return setSeat({ code: parsed.data, token: answer.data.token });
                // Signed in: their own name, and straight to the seat
                if (answer.data.name) void take(parsed.data, answer.data.name);
            }
        );
        return () => {
            live = false;
        };
    }, [given]);

    const forget = useCallback(() => {
        setEnded(true);
        setSeat((current) => {
            if (current) localStorage.removeItem(seatKey(current.code));
            return current;
        });
    }, []);

    const join = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!code.success || !nickname.success || busy) return;
        await take(code.data, nickname.data);
    };

    async function take(at: string, as: string) {
        setBusy(true);
        setError(null);
        setName(as);
        const answer = await call<{ token: string; account?: boolean }>(`party/${at}/join`, "POST", {
            name: as
        });
        setBusy(false);
        if (!answer.ok && answer.error === "signin") return signIn(`/play/${at}`);
        if (!answer.ok) return setError(answer.error);
        localStorage.setItem(seatKey(at), answer.data.token);
        // The same seat, inside the dashboard, where the match's conversation is
        if (answer.data.account && window.location.pathname.startsWith("/play"))
            return window.location.assign(`/games/match?match=${at}`);
        // A reload looks for the seat under the code in the address
        if (window.location.pathname.startsWith("/play"))
            window.history.replaceState(null, "", `/play/${at}`);
        setEnded(false);
        setSeat({ code: at, token: answer.data.token });
    }

    const leave = async () => {
        if (!seat || busy) return;
        const sure = await confirm({
            title: t("party.leaveTitle"),
            description: t("party.leaveBody"),
            confirmLabel: t("party.leave"),
            danger: true
        });
        if (!sure) return;
        setBusy(true);
        setError(null);
        const answer = await call(`party/${seat.code}/act`, "POST", {
            token: seat.token,
            action: { type: "leave" }
        });
        setBusy(false);
        // Not found means the seat was already gone
        if (!answer.ok && answer.error !== "missing") return setError(answer.error);
        localStorage.removeItem(seatKey(seat.code));
        setTyped(seat.code);
        setSeat(null);
    };

    return (
        <main ref={root} className="kit-root mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-4 p-4">
            {confirmNode}
            <KitStyles />
            {seat ? (
                <GameStage
                    title={t("party.matchTitle", { code: seat.code })}
                    accent={ACCENTS.quiz}
                    mood="lobby"
                    exit={
                        !ended && (
                            <Button
                                variant="ghost"
                                size="sm"
                                data-back
                                disabled={busy}
                                onClick={() => void leave()}
                            >
                                <LogOut className="h-4 w-4" aria-hidden />
                                {t("party.leave")}
                            </Button>
                        )
                    }
                >
                    <p role="alert" className="text-center text-sm text-danger">
                        {error && t(`party.errors.${error}`)}
                    </p>
                    <RemoteMatch code={seat.code} token={seat.token} onClosed={forget} />
                </GameStage>
            ) : (
                <form onSubmit={join} className="kit-rise m-auto flex w-full max-w-sm flex-col gap-4">
                    <Gamepad2 className="kit-bob mx-auto h-16 w-16 text-primary" aria-hidden />
                    <h1 className="text-center text-2xl font-semibold">{t("party.joinTitle")}</h1>
                    <label className="flex flex-col gap-1 text-sm">
                        {t("party.joinCode")}
                        <Input
                            value={typed}
                            onChange={(event) => setTyped(event.target.value.toUpperCase())}
                            maxLength={16}
                            autoCapitalize="characters"
                            autoComplete="off"
                            autoFocus={!given}
                            required
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        {t("party.nickname")}
                        <Input
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            maxLength={20}
                            autoComplete="nickname"
                            autoFocus={Boolean(given)}
                            required
                        />
                    </label>
                    <p role="alert" className="text-sm text-danger">
                        {error && t(`party.errors.${error}`)}
                    </p>
                    <Button type="submit" size="lg" disabled={!ready}>
                        {t("party.join")}
                    </Button>
                </form>
            )}
        </main>
    );
}
