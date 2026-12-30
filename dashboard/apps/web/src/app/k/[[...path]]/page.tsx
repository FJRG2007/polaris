/**
 * Something in Places handed out as a link, for somebody with no account.
 *
 * No session: the token in the address is the whole of the right, and every
 * bound on it - dates, hours, uses, which actions, only near the place - is
 * judged on the server for each press (`lib/access/grants` `linkReach`). A
 * door and a camera are Places' to draw, so their page comes from the app's
 * bundle, and so does a wall panel, drawn full screen; a UPS, a NAS, a server, a domain and a terminal are core's and drawn here. A link that opens nothing says why in one sentence
 * and nothing about what it was.
 */

import "@/lib/app-host/server";
import type { Metadata } from "next";
import { UpsGuest } from "./ups-guest";
import { StatusGuest } from "./status-guest";
import { ConnectivityGuest } from "./connectivity-guest";
import { connectivityReport } from "@/lib/connectivity/outage-tracker";
import { sharedConnectivityReport } from "@/lib/connectivity/access";
import { notFound } from "next/navigation";
import { LinkPasswordForm } from "@/components/link-password-form";
import { unlockGrantLinkAction } from "./actions";
import { linkReach } from "@/lib/access/grants";
import { upsGuestView } from "@/lib/ups/ups-guest";
import { guestStatusView } from "@/lib/access/guest-status";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { LinkUnavailable, PublicShell } from "@/components/public-shell";
import { renderAppPage, type AppPageProps } from "@/lib/app-bundles/serve-page";
import { artifactDetail } from "@/lib/agents/session-artifacts";
import { SharedArtifact } from "./artifact-guest";
import { z } from "zod";
import { ReviewGuest } from "./review-guest";
import { guestBoard } from "@/lib/review-boards/store";
import { linkPreviewMetadata } from "@/lib/link-preview/metadata";
import { TerminalGuest } from "./terminal-guest";
import { linkedTerminal } from "@/lib/terminal/instances";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A lent link opens a door, a camera or a device: its preview never names which. */
export async function generateMetadata(): Promise<Metadata> {
    return {
        robots: { index: false, follow: false },
        ...(await linkPreviewMetadata("access", ""))
    };
}

export default async function GuestLinkPage(props: AppPageProps) {
    const { path = [] } = await props.params;
    if (path.length !== 1) notFound();
    const token = String(path[0]);
    const [reached, words] = await Promise.all([linkReach(token), getTranslations("publicPages")]);
    if (!reached) return <LinkUnavailable message={words("guestLink.gone")} />;
    if (reached.standing === "password") {
        return <LinkPasswordForm token={token} unlock={unlockGrantLinkAction} />;
    }
    if (reached.standing !== "live") {
        const signIn =
            reached.standing === "signin" || reached.standing === "denied"
                ? { back: `/k/${token}`, another: reached.standing === "denied" }
                : undefined;
        return (
            <LinkUnavailable
                message={words(`guestLink.standing.${reached.standing}`)}
                signIn={signIn}
            />
        );
    }
    // A wall panel is the whole screen of a tablet on a wall: no header, no
    // way into the app, nothing around the cards.
    if (reached.subjectType === "place.panel") {
        return (
            <Messages namespaces={["publicPages"]}>
                {await renderAppPage("/k", "home", props, { public: true })}
            </Messages>
        );
    }
    if (
        reached.subjectType === "place.device" ||
        reached.subjectType === "place.camera" ||
        reached.subjectType === "place.room"
    ) {
        return (
            <PublicShell>
                <Messages namespaces={["publicPages"]}>
                    {await renderAppPage("/k", "home", props, { public: true })}
                </Messages>
            </PublicShell>
        );
    }
    if (reached.subjectType === "place.ups") {
        const view = await upsGuestView(token);
        if (!view) return <LinkUnavailable message={words("guestLink.gone")} />;
        return (
            <PublicShell>
                <Messages namespaces={["servers", "publicPages"]}>
                    <UpsGuest token={token} initial={view} />
                </Messages>
            </PublicShell>
        );
    }
    if (
        reached.subjectType === "place.nas" ||
        reached.subjectType === "place.server" ||
        reached.subjectType === "place.domain"
    ) {
        const view = await guestStatusView(token);
        if (!view) return <LinkUnavailable message={words("guestLink.gone")} />;
        return (
            <PublicShell>
                <StatusGuest view={view} />
            </PublicShell>
        );
    }
    if (reached.subjectType === "agents.artifact") {
        const detail = await artifactDetail(reached.subjectId);
        if (!detail) return <LinkUnavailable message={words("guestLink.gone")} />;
        return (
            <PublicShell>
                <Messages namespaces={["polar", "publicPages", "driveViewer"]}>
                    <SharedArtifact token={token} artifact={detail.artifact} versions={detail.versions} />
                </Messages>
            </PublicShell>
        );
    }
    if (reached.subjectType === "polar.board") {
        // A child of the linked board is opened with `?board=`.
        const asked = z.string().uuid().safeParse((await props.searchParams)?.board);
        const board = await guestBoard(reached.subjectId, asked.success ? asked.data : reached.subjectId);
        if (!board) return <LinkUnavailable message={words("guestLink.gone")} />;
        return (
            <PublicShell className="max-w-7xl">
                <Messages namespaces={["polar", "publicPages", "components", "chat"]}>
                    <ReviewGuest token={token} initial={board} />
                </Messages>
            </PublicShell>
        );
    }
    if (reached.subjectType === "terminal.instance") {
        const [terminal, account] = await Promise.all([linkedTerminal(reached.subjectId), getTranslations("account")]);
        if (!terminal) return <LinkUnavailable message={words("guestLink.gone")} />;
        return (
            <PublicShell className="max-w-4xl">
                <Messages namespaces={["account", "publicPages"]}>
                    <TerminalGuest
                        token={token}
                        terminalId={terminal.view.id}
                        name={terminal.view.name ?? account("terminals.page.linkTitle")}
                    />
                </Messages>
            </PublicShell>
        );
    }
    if (reached.subjectType === "watch.connectivity") {
        const report = sharedConnectivityReport(await connectivityReport());
        return (
            <PublicShell>
                <ConnectivityGuest
                    report={report}
                    until={reached.grant.until?.toISOString() ?? null}
                />
            </PublicShell>
        );
    }
    return <LinkUnavailable message={words("guestLink.gone")} />;
}
