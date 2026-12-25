"use client";

/** A phone joining by code: a nickname, then the game. */

import Link from "next/link";
import { useArcadeT } from "../i18n";
import { call, type Failure } from "./api";
import { Button, Input } from "@polaris/ui";
import { RemoteMatch } from "./remote-match";
import { useGameInput } from "./use-game-input";
import { useCallback, useEffect, useRef, useState } from "react";
import { codeSchema, nicknameSchema } from "../../lib/party/schema";

const seatKey = (code: string) => `polaris.arcade.seat.${code}`;

export function JoinScreen({ code: given }: { code: string }) {
    const t = useArcadeT();
    const root = useRef<HTMLElement>(null);
    useGameInput(root);
    const [typed, setTyped] = useState(given);
    const [name, setName] = useState("");
    const [seat, setSeat] = useState<{ code: string; token: string } | null>(null);
    const [error, setError] = useState<Failure | null>(null);
    const [busy, setBusy] = useState(false);
    const code = codeSchema.safeParse(typed);
    const nickname = nicknameSchema.safeParse(name);
    const ready = code.success && nickname.success && !busy;

    // A reloaded page takes its seat back
    useEffect(() => {
        const parsed = codeSchema.safeParse(given);
        if (!parsed.success) return;
        const token = sessionStorage.getItem(seatKey(parsed.data));
        if (token) setSeat({ code: parsed.data, token });
    }, [given]);

    const forget = useCallback(() => {
        setSeat((current) => {
            if (current) sessionStorage.removeItem(seatKey(current.code));
            return current;
        });
    }, []);

    const join = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!code.success || !nickname.success || busy) return;
        setBusy(true);
        setError(null);
        const answer = await call<{ token: string }>(`party/${code.data}/join`, "POST", {
            name: nickname.data
        });
        setBusy(false);
        if (!answer.ok) return setError(answer.error);
        sessionStorage.setItem(seatKey(code.data), answer.data.token);
        setSeat({ code: code.data, token: answer.data.token });
    };

    return (
        <main ref={root} className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-4 p-4">
            {seat ? (
                <RemoteMatch code={seat.code} token={seat.token} onClosed={forget} />
            ) : (
                <form onSubmit={join} className="mx-auto mt-12 flex w-full max-w-sm flex-col gap-4">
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
                    {error === "signin" && (
                        <Button asChild variant="outline">
                            <Link href="/games">{t("party.errors.signin")}</Link>
                        </Button>
                    )}
                    <Button type="submit" size="lg" disabled={!ready}>
                        {t("party.join")}
                    </Button>
                </form>
            )}
        </main>
    );
}
