"use client";

/**
 * The unlock form. Defaults to the PIN when one is set - that is the whole point
 * of having it - with the password always available underneath, so a forgotten
 * PIN never becomes a dead end.
 */

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, CardTitle, Input, PolarisMark } from "@polaris/ui";
import { useSignOut } from "@/components/use-sign-out";
import { unlockSessionAction } from "./actions";
import { postLoginTarget } from "../login/post-login-target";
import { QuickPinInput, pinReady } from "@/components/quick-pin-input";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { gatePasswordToSend } from "@/lib/password-proof-client";

export function LockView({
    name,
    email,
    hasPin,
    pinLength
}: {
    name: string;
    email: string;
    hasPin: boolean;
    pinLength: number | null;
}) {
    const router = useRouter();
    const t = useTranslations("auth");
    const [signOut, signOutDialog] = useSignOut();
    const [method, setMethod] = useState<"pin" | "password">(hasPin ? "pin" : "password");
    const [pending, setPending] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pin, setPin] = useState("");
    const box = useRef<HTMLInputElement>(null);
    // One check per PIN: the last digit and the button can both ask.
    const checking = useRef(false);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const secret =
            method === "pin" ? pin : String(new FormData(event.currentTarget).get("secret") ?? "");
        if (checking.current) return;
        // aria-disabled, never `disabled`: a disabled default button makes the
        // browser drop Enter without a word.
        if (method === "pin" && !pinReady(pin, pinLength)) {
            setError(t("form.codeIncomplete"));
            box.current?.focus();
            return;
        }
        checking.current = true;
        setPending(true);
        setProtecting(false);
        setError(null);
        // The password goes as an OPAQUE proof when the account has one; the PIN as typed.
        const sent =
            method === "pin" ? secret : await gatePasswordToSend(secret, () => setProtecting(true));
        const result = await unlockSessionAction(sent, method);
        setPending(false);
        checking.current = false;
        if (result.error) {
            setError(result.error);
            if (method === "pin") {
                setPin("");
                box.current?.focus();
            }
            return;
        }
        router.push(postLoginTarget());
        router.refresh();
    }

    async function onSignOut() {
        setError(null);
        const refused = await signOut();
        if (refused) setError(refused);
    }

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            {signOutDialog}
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle>{t("lock.title")}</CardTitle>
                </CardHeader>
                <CardBody>
                    <p className="mb-3 text-center text-sm text-muted-foreground">
                        {name} <span className="block truncate text-xs">{email}</span>
                    </p>
                    <form onSubmit={onSubmit} className="flex flex-col gap-3">
                        <label className="flex flex-col gap-1 text-sm">
                            {method === "pin" ? t("lock.pin") : t("lock.password")}
                            {method === "pin" ? (
                                <QuickPinInput
                                    ref={box}
                                    name="secret"
                                    autoFocus
                                    length={pinLength}
                                    value={pin}
                                    readOnly={pending}
                                    onValueChange={setPin}
                                    required
                                />
                            ) : (
                                <Input
                                    name="secret"
                                    type="password"
                                    autoFocus
                                    autoComplete="current-password"
                                    required
                                />
                            )}
                        </label>
                        {error ? (
                            <p role="alert" className="text-sm text-danger">
                                {error}
                            </p>
                        ) : null}
                        <Button
                            type="submit"
                            disabled={pending}
                            aria-disabled={method === "pin" && !pinReady(pin, pinLength)}
                        >
                            {pending ? (
                                <SlowSubmitLabel
                                    busyLabel={t("lock.unlocking")}
                                    protecting={protecting}
                                />
                            ) : (
                                t("lock.unlock")
                            )}
                        </Button>
                    </form>
                    <div className="mt-4 flex justify-between text-xs">
                        {hasPin ? (
                            <button
                                type="button"
                                className="text-muted-foreground underline-offset-2 hover:underline"
                                onClick={() => {
                                    setMethod(method === "pin" ? "password" : "pin");
                                    setPin("");
                                    setError(null);
                                }}
                            >
                                {method === "pin" ? t("lock.usePassword") : t("lock.usePin")}
                            </button>
                        ) : (
                            <span />
                        )}
                        <button
                            type="button"
                            className="text-muted-foreground underline-offset-2 hover:underline"
                            onClick={() => void onSignOut()}
                        >
                            {t("lock.signOut")}
                        </button>
                    </div>
                </CardBody>
            </Card>
        </main>
    );
}
