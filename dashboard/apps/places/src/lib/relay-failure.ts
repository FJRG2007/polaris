/**
 * Turning what the relay says into what a person can do about it.
 *
 * Asking the relay for a frame from a camera that will not open answers `200`
 * with an empty body. Not an error - go2rtc did its job and there was no
 * picture at the end of it - and the stream record it keeps carries no error
 * either. The reason exists in exactly one place, go2rtc's own log, and it is a
 * line written for whoever wrote go2rtc: `error="streams: 401 Unauthorized"`.
 *
 * Nobody using Polaris has a container to read that in, and "401" is not a
 * sentence anybody can act on anyway. So the line is matched against the
 * failures that actually happen to cameras and turned into the thing to go and
 * do - which for the commonest one is a switch in the maker's phone app that
 * has nothing to do with Polaris at all.
 *
 * Pure, so every one of these translations is a test rather than something
 * somebody has to reproduce with a camera.
 */

import { redactSource } from "./vendors";

/** How much of the relay's log is worth reading back. Its reason is always the
 *  most recent line about this camera; older ones are a different attempt. */
export const RELAY_LOG_TAIL = 8000;

/** What is said when the relay had nothing to say. Names the two causes that
 *  account for nearly all of these rather than describing the silence. */
export const UNEXPLAINED =
    "The camera accepted the connection and sent no video. The commonest cause by far is the password: on a Tapo it is the one for your TP-Link account, not one set on the camera. After that, Third-Party Compatibility being off in the Tapo app under Me > Third-Party Services - and on a battery model, the camera going back to sleep.";

/** What is said when a battery camera did not answer at all. Not an error: the
 *  camera sleeps between uses and its radio takes a few seconds to come back. */
export const BATTERY_ASLEEP =
    "The camera is asleep or out of reach and did not wake. Check its battery and Wi-Fi signal, and that the Tapo app shows the same address, then try again.";

/** The relay failing to reach a camera at all, as opposed to the camera
 *  refusing it. */
const UNREACHABLE = /i\/o timeout|timeout|deadline exceeded|no route to host|connection refused|dial tcp/i;

/**
 * The failures worth naming, most specific first.
 *
 * Each one is a thing that happens to a real camera and has a different answer,
 * so they are matched in the order that keeps the specific one from being eaten
 * by the general one below it.
 */
const REASONS: readonly { readonly test: RegExp; readonly say: string }[] = [
    {
        // The one this file exists for. It says the plain thing first: the
        // camera was given a password and did not accept it. The switch is
        // second because it is the likelier cause only once the password has
        // been ruled out, and leading with it sends somebody to check an app
        // setting that is already on while the wrong password sits in the form.
        test: /\b401\b|unauthorized|auth(entication)? failed|wrong password/i,
        say: "The camera refused the password. It is the one for your TP-Link account - the one you sign into the Tapo app with - and not one set on the camera. If that is what you typed, check Third-Party Compatibility is on in the Tapo app, under Me > Third-Party Services."
    },
    {
        // go2rtc's words for any refusal that is neither a password nor a
        // missing path. On a Tapo it is nearly always the lock it puts on its
        // video after several wrong passwords ("400 Server is locked"), which
        // lifts by itself after about half an hour - and every new attempt
        // while it holds is one more wrong try.
        test: /wrong response on DESCRIBE|server is locked/i,
        say: "The camera turned the video request down. A Tapo locks its video for about 30 minutes after several wrong passwords: check the password in this camera's settings, close its live view, and try again once the lock has lifted."
    },
    {
        test: /\b403\b|forbidden/i,
        say: "The camera refused the connection outright. Its account may not be allowed to stream, or another app is holding the one connection it gives."
    },
    {
        test: /\b404\b|not found|no such stream/i,
        say: "The camera has no stream at that address. If it is a make with a stream path, the path is wrong; if it is one that picks by quality, it may publish only its full-size stream."
    },
    {
        test: UNREACHABLE,
        say: "The camera stopped answering partway through. On a battery model that is it going back to sleep; otherwise it is the network between here and it."
    },
    {
        test: /unsupported|unknown codec|no video/i,
        say: "The camera is sending something the relay cannot read. That is usually a codec this relay does not carry yet."
    }
];

/**
 * Why the last attempt failed, from the relay's log, or null when its log says
 * nothing about a failure.
 *
 * With `battery`, silence from the camera reads as asleep or out of reach.
 *
 * Only the tail is read and only the last matching line counts: a camera that
 * failed an hour ago for another reason must not be reported as the reason it
 * failed just now.
 */
export function explainRelayFailure(
    log: string,
    options: { battery?: boolean } = {}
): string | null {
    const lines = log.split(/\r?\n/).filter((line) => /err|error/i.test(line));
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index]!;
        for (const reason of REASONS) {
            if (!reason.test.test(line)) continue;
            // On a battery model nothing answering is the camera asleep or
            // out of reach, not a connection that broke partway through.
            return options.battery && reason.test === UNREACHABLE ? BATTERY_ASLEEP : reason.say;
        }
    }
    return null;
}

/** The relay's own words, for a failure none of the above recognizes. Redacted,
 *  because its log quotes the source it was given and the source carries the
 *  camera password. */
export function relaySaid(log: string): string | null {
    const lines = log.split(/\r?\n/).filter((line) => /err|error/i.test(line));
    const last = lines[lines.length - 1];
    if (!last) return null;
    const quoted = last.match(/error="([^"]{1,200})"/)?.[1] ?? last.slice(-200);
    return redactSource(quoted.trim()) || null;
}
