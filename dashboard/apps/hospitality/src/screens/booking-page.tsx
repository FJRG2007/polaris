/**
 * `/hospitality-link/b/<slug>`: a venue's booking page, opened from its
 * website, a social profile or a QR. No sign-in: the slug is the only key, and
 * it books at one venue while the venue has it turned on, nothing else.
 * Limited per address before the slug is looked at. Never indexed (the
 * dashboard says noindex for every page). The page's words follow the
 * reader's Polaris language like every other public page.
 */

import { host } from "@polaris/app-host";
import { Gone } from "./public-menu-page";
import { readBookingPage } from "../lib/public-booking";
import { BookingForm, type BookingWords } from "./booking-form";
import { hospitalityT, type HospitalityTranslator } from "../lib/i18n";

/** Booking pages one address may open per minute. */
const PER_MINUTE = 30;

async function allowed(): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    return (await host.rateLimitService.rateLimit(`hospitality.booking.page:${ip}`, PER_MINUTE, 60_000)).ok;
}

export function bookingWords(t: HospitalityTranslator): BookingWords {
    const w = (key: string, values?: Record<string, string | number>) => t(`booking.${key}` as never, values as never);
    return {
        title: w("title"),
        name: w("name"),
        phone: w("phone"),
        phoneHint: w("phoneHint"),
        party: w("party"),
        fewer: w("fewer"),
        more: w("more"),
        day: w("day"),
        time: w("time"),
        note: w("note"),
        notePlaceholder: w("notePlaceholder"),
        required: w("required"),
        invalidName: w("invalidName"),
        invalidPhone: w("invalidPhone"),
        invalidDay: w("invalidDay"),
        invalidTime: w("invalidTime"),
        send: w("send"),
        sending: w("sending"),
        doneTitle: w("doneTitle"),
        done: w("done", { name: "{name}", party: "{party}", when: "{when}" }),
        another: w("another"),
        maxParty: w("maxParty", { count: "{count}" }),
        privacy: w("privacy", { venue: "{venue}" }),
        errors: {
            past: w("errors.past"),
            tooSoon: w("errors.tooSoon"),
            tooFar: w("errors.tooFar"),
            tooMany: w("errors.tooMany"),
            full: w("errors.full"),
            gone: w("errors.gone"),
            invalid: w("errors.invalid"),
            slow: w("errors.slow"),
            offline: w("errors.offline")
        }
    };
}

export async function BookingPage({ slug }: { slug: string }) {
    const t = await hospitalityT();
    if (!(await allowed())) return <Gone title={t("guestMenu.slowTitle")} body={t("guestMenu.slow")} />;
    const page = await readBookingPage(slug);
    if (!page) return <Gone title={t("booking.goneTitle")} body={t("booking.gone")} />;
    return (
        <main className="flex min-h-dvh justify-center bg-muted/40 px-4 py-6">
            {/* The link is the page's only key: nothing followed from here sends it on. */}
            <meta name="referrer" content="no-referrer" />
            <div className="flex w-full max-w-md min-w-0 flex-col">
                <BookingForm slug={slug} page={page} locale={await host.i18nRequest.getLocale()} words={bookingWords(t)} />
            </div>
        </main>
    );
}
