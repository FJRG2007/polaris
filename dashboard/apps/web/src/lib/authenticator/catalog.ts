/**
 * The authenticator apps the setup step recommends, with the store pages for each
 * platform. Every address was fetched and confirmed; an app with no confirmed
 * link for a platform simply has none there and is not offered on it.
 *
 * Desktop has no store: it lists the apps that have a desktop or browser page,
 * and the QR code on screen is the way in for the rest.
 */

import type { DevicePlatform } from "@/lib/authenticator/device";

export type AuthenticatorAppId =
    | "google"
    | "microsoft"
    | "authy"
    | "proton"
    | "twofas"
    | "aegis"
    | "ente";

export interface AuthenticatorApp {
    id: AuthenticatorAppId;
    name: string;
    /** Official mark, served from /public. */
    logo: string;
    ios?: string;
    android?: string;
    /** A download or browser-extension page that works from a computer. */
    desktop?: string;
}

export const AUTHENTICATOR_APPS: readonly AuthenticatorApp[] = [
    {
        id: "google",
        name: "Google Authenticator",
        logo: "/logos/authenticators/google-authenticator.svg",
        ios: "https://apps.apple.com/us/app/google-authenticator/id388497605",
        android: "https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2"
    },
    {
        id: "microsoft",
        name: "Microsoft Authenticator",
        logo: "/logos/brands/microsoft.svg",
        ios: "https://apps.apple.com/us/app/microsoft-authenticator/id983156458",
        android: "https://play.google.com/store/apps/details?id=com.azure.authenticator"
    },
    {
        id: "proton",
        name: "Proton Authenticator",
        logo: "/logos/authenticators/proton-authenticator.svg",
        ios: "https://apps.apple.com/app/apple-store/id6741758667?pt=106513916&ct=pme_all_auto&mt=8",
        android: "https://play.google.com/store/apps/details?id=proton.android.authenticator",
        desktop: "https://proton.me/authenticator/download"
    },
    {
        id: "twofas",
        name: "2FAS",
        logo: "/logos/authenticators/2fas.svg",
        ios: "https://apps.apple.com/us/app/2fas-auth/id1217793794",
        android: "https://play.google.com/store/apps/details?id=com.twofasapp",
        desktop: "https://2fas.com/auth/"
    },
    {
        id: "authy",
        name: "Authy",
        logo: "/logos/authenticators/authy.svg",
        ios: "https://apps.apple.com/us/app/twilio-authy/id494168017",
        android: "https://play.google.com/store/apps/details?id=com.authy.authy"
    },
    {
        id: "ente",
        name: "Ente Auth",
        logo: "/logos/authenticators/ente.svg",
        ios: "https://apps.apple.com/us/app/ente-auth/id6444121398",
        android: "https://play.google.com/store/apps/details?id=io.ente.auth"
    },
    {
        id: "aegis",
        name: "Aegis",
        logo: "/logos/authenticators/aegis.svg",
        android: "https://play.google.com/store/apps/details?id=com.beemdevelopment.aegis"
    }
];

/** The apps worth showing on a platform, each paired with the link to get it there. */
export function appsFor(platform: DevicePlatform): { app: AuthenticatorApp; href: string }[] {
    const out: { app: AuthenticatorApp; href: string }[] = [];
    for (const app of AUTHENTICATOR_APPS) {
        const href = app[platform];
        if (href) out.push({ app, href });
    }
    return out;
}
