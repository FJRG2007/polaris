"use client";

/**
 * What a passkey name field opens on: this browser and its system. Empty until
 * mounted, since the server has no `navigator` to read.
 */

import { useEffect, useState } from "react";
import { passkeyDeviceLabel } from "@/lib/passkey-device-label";
import { useTranslations } from "@/components/i18n/i18n-provider";

interface UserAgentData {
    brands?: readonly { brand: string; version: string }[];
    platform?: string;
}

export function usePasskeyNameGuess(): string {
    const t = useTranslations("accountSecurity");
    const [guess, setGuess] = useState("");
    useEffect(() => {
        const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
        // Written the way the client-hints headers are, which is what the reader takes.
        const brands = data?.brands
            ?.map(({ brand, version }) => `"${brand}";v="${version}"`)
            .join(", ");
        const platform = data?.platform ? `"${data.platform}"` : null;
        setGuess(passkeyDeviceLabel(t, navigator.userAgent, brands, platform) ?? "");
    }, [t]);
    return guess;
}
