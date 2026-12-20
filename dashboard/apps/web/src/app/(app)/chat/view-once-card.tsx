"use client";

/**
 * A photo, video, recording or text sent to be seen once, as a message draws it.
 *
 * Never the file until it is opened: a closed card. Pressed, it opens once -
 * in the phone app's own protected screen, or in a browser and the desktop app
 * in `ViewOnceViewer` - and is then spent for this account on every device.
 * The sender sees who has opened it. See `lib/chat/view-once`.
 *
 * Sealed in an end-to-end encrypted chat, the same card: the key that opens it
 * came in the message this page opened, and is used here or handed to the
 * phone app's own screen (`openViewOnceSealed`). An app too old to open a
 * sealed one says to update rather than offering a button that cannot work.
 */

import { cn } from "@polaris/ui";
import { useState, useSyncExternalStore } from "react";
import type { ChatAttachmentView } from "@/lib/chat/messages";
import { viewOnceText } from "@/lib/chat/view-once-choice";
import { canViewOnce, canViewOnceSealed, openViewOnce, openViewOnceSealed } from "@/lib/mobile-bridge";
import { viewOnceRef } from "@/lib/chat/e2ee/sealed-files";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { openOnceHere, type OpenedOnce } from "./view-once-open";
import { ViewOnceViewer } from "./view-once-viewer";

const never = () => () => {};

/**
 * The mark a view-once message is known by: a "1" in a broken ring while it is
 * still to be seen, the plain ring once it has been. The same shape WhatsApp
 * and Signal use, so it reads without a word.
 */
function OnceMark({ spent }: { spent: boolean }) {
    return (
        <svg
            viewBox="0 0 24 24"
            className={cn("size-5 shrink-0", spent ? "text-muted-foreground" : "text-primary")}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            aria-hidden
        >
            <circle cx="12" cy="12" r="9" strokeDasharray={spent ? undefined : "4 2.6"} />
            {!spent && <path d="M10.5 9.5 12.5 8v8" />}
        </svg>
    );
}

export function ViewOnceCard({
    file,
    mine,
    direct = false
}: {
    file: ChatAttachmentView & { viewOnce: NonNullable<ChatAttachmentView["viewOnce"]> };
    mine: boolean;
    /** A conversation with one other person, where "opened" can only mean them. */
    direct?: boolean;
}) {
    const t = useTranslations("chat");
    // Read after hydration: the server has no phone to ask.
    const app = useSyncExternalStore(never, canViewOnce, () => false);
    const sealedReady = useSyncExternalStore(never, canViewOnceSealed, () => false);
    // A sealed one opens only with its key, known once its message opened on this device.
    const ref = file.sealed ? viewOnceRef(file.id) : undefined;
    // In the phone app it opens in the app's own screen; anywhere else, here.
    const phone = file.sealed ? sealedReady : app;
    const outdated = Boolean(file.sealed) && app && !sealedReady;
    // Opened (or refused as spent) on this page, before the list says so.
    const [spentHere, setSpentHere] = useState(false);
    const [viewing, setViewing] = useState<OpenedOnce | null>(null);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState("");
    const opened = file.viewOnce.opened || spentHere;
    const { openedCount, gone } = file.viewOnce;
    // Only what it is, the way WhatsApp draws it: how it was taken and how long
    // it stays up are for the screen that shows it, not a hint before it opens.
    // A sealed one whose message has not opened here carries no type yet: named as what it is
    // (view once), never guessed a photo when it may be a text.
    const locked = Boolean(file.sealed) && ref === undefined;
    const what = locked
        ? t("viewOnce.label")
        : viewOnceText(file.contentType)
        ? t("viewOnce.message")
        : file.contentType.startsWith("video/")
          ? t("viewOnce.video")
          : file.contentType.startsWith("audio/")
            ? t("viewOnce.audio")
            : t("viewOnce.photo");
    // Opened only in the phone app, where the window is kept out of screenshots;
    // the server refuses any other open (`api/chat/attachments/[id]/once`).
    const elsewhere = !app;
    const openable = !mine && !opened && !gone && !outdated && !elsewhere && (!file.sealed || ref !== undefined);
    const spent = opened || gone || (mine && openedCount > 0);

    // Where it came from, the way Snapchat marks a picture that was not taken there
    // and then: said on the card, never the picture itself.
    const source =
        file.viewOnce.captured === "camera"
            ? t("viewOnce.fromCamera")
            : file.viewOnce.captured === "gallery"
              ? t("viewOnce.fromGallery")
              : null;
    const title = !mine && opened ? t("viewOnce.opened") : source ? `${what} - ${source}` : what;
    const status = mine
        ? openedCount > 0
            ? direct
                ? t("viewOnce.opened")
                : t("viewOnce.openedBy", { count: openedCount })
            : null
        : opened
          ? failure || null
          : gone
            ? t("viewOnce.gone")
            : outdated
              ? t("viewOnce.updateApp")
              : elsewhere
                ? t("viewOnce.onPhone")
              : locked
                ? t("sealedHere.viewOnceLocked")
                : failure
                ? failure
                : busy
                  ? t("viewOnce.opening")
                  : openable
                    ? t("viewOnce.open")
                    : null;

    const openHere = async () => {
        if (busy) return;
        setBusy(true);
        setFailure("");
        try {
            const answer = await openOnceHere(file.id, ref);
            if ("error" in answer) {
                if (answer.spent) setSpentHere(true);
                // Spent on the server and never shown: said, rather than "Opened".
                if (answer.lost) setFailure(t("viewOnce.notShown"));
                else if (!answer.spent) setFailure(answer.error || t("viewOnce.notOpened"));
                return;
            }
            setSpentHere(true);
            setViewing(answer);
        } catch (caught) {
            console.warn("polaris: a view-once file did not open:", caught);
            setFailure(t("viewOnce.notOpened"));
        } finally {
            // Never left on "Opening..." whatever went wrong on the way.
            setBusy(false);
        }
    };
    const open = () => {
        if (phone) {
            // The app's own screen opens it; when the app turned it down (an older bridge, a
            // screen it could not show), said on the card rather than a press that did nothing.
            const handed = ref ? openViewOnceSealed(file.id, ref) : openViewOnce(file.id);
            if (!handed) setFailure(t("viewOnce.notOpened"));
            return;
        }
        void openHere();
    };

    const body = (
        <>
            <OnceMark spent={spent} />
            <span className="sr-only">{t("viewOnce.label")}</span>
            <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium" title={title}>
                    {title}
                </span>
                {status && (
                    <span className="truncate text-muted-foreground" title={status}>
                        {status}
                    </span>
                )}
            </span>
        </>
    );
    const shape =
        "flex w-fit min-w-0 max-w-xs items-center gap-2.5 rounded-md border border-border bg-card px-3 py-2 text-start text-xs";

    const viewer = viewing && <ViewOnceViewer opened={viewing} title={what} onClose={() => setViewing(null)} />;
    if (!openable) {
        return (
            <>
                <div className={cn(shape, (opened || gone) && "opacity-70")}>{body}</div>
                {viewer}
            </>
        );
    }
    return (
        <button
            type="button"
            className={cn(shape, "transition-colors hover:bg-card-hover")}
            aria-busy={busy || undefined}
            onClick={open}
        >
            {body}
        </button>
    );
}
