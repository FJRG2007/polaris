"use client";

/**
 * The browser side of a public page: the forced theme, the visitor's language,
 * a refresh while the tab is watched, and the way through a locked door.
 */

import { useRouter } from "next/navigation";
import { useStatusT, unwrap } from "./i18n";
import { useEffect, useState } from "react";
import { Button, Input, pollWhileVisible, Select } from "@polaris/ui";
import { requestAccessLinkAction, unlockAction } from "../actions/public";

const REFRESH_MS = 60_000;
export const LANGUAGE_COOKIE = "sp_lang";
const LANGUAGES = [
    { value: "en-US", label: "English" },
    { value: "es-ES", label: "Español" }
];

export function LivePage({ theme }: { theme: string }) {
    const router = useRouter();
    useEffect(() => pollWhileVisible(() => router.refresh(), REFRESH_MS), [router]);
    useEffect(() => {
        if (theme !== "light" && theme !== "dark") return;
        const root = document.documentElement;
        const before = root.className;
        root.classList.remove("light", "system", "dark");
        root.classList.add(theme);
        return () => {
            root.className = before;
        };
    }, [theme]);
    return null;
}

export function LanguageSwitch({ locale, label }: { locale: string; label: string }) {
    const router = useRouter();
    return (
        <div className="w-36" aria-label={label}>
            <Select
                value={locale}
                options={LANGUAGES}
                onValueChange={(next) => {
                    document.cookie = `${LANGUAGE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
                    router.refresh();
                }}
            />
        </div>
    );
}

/** Asks for the password, or for the address to mail a link to. */
export function Unlock({ slug, mode }: { slug: string; mode: "password" | "allowlist" }) {
    const t = useStatusT();
    const router = useRouter();
    const [value, setValue] = useState("");
    const [pending, setPending] = useState(false);
    const [said, setSaid] = useState<string | null>(null);
    const password = mode === "password";
    return (
        <form
            className="flex w-full flex-col gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                if (!value.trim() || pending) return;
                setPending(true);
                setSaid(null);
                unwrap(
                    () =>
                        password
                            ? unlockAction({ slug, password: value })
                            : requestAccessLinkAction({ slug, email: value }),
                    t("errors.generic")
                )
                    .then(() => (password ? router.refresh() : setSaid(t("access.sent"))))
                    .catch((caught: Error) => setSaid(caught.message))
                    .finally(() => setPending(false));
            }}
        >
            <label className="text-xs font-medium" htmlFor="sp-unlock">
                {password ? t("access.password") : t("access.email")}
            </label>
            <Input
                id="sp-unlock"
                type={password ? "password" : "email"}
                autoComplete={password ? "current-password" : "email"}
                value={value}
                maxLength={password ? 200 : 254}
                onChange={(event) => setValue(event.target.value)}
            />
            <Button type="submit" aria-disabled={!value.trim() || pending}>
                {password ? t("access.enter") : t("access.send")}
            </Button>
            {said ? (
                <p className="text-xs text-muted-foreground" role="status">
                    {said}
                </p>
            ) : null}
        </form>
    );
}
