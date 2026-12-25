/**
 * The direct link from the phone to the game's page: a WebRTC data channel, so
 * a press does not travel through the server. The offer and the answer go
 * through the pad's own routes; where no direct path exists the frames keep
 * going over HTTP, so nothing needs setting up. No STUN or TURN server is
 * asked: on the home network the two devices find each other on their own.
 *
 * What the design follows:
 * - Netflix game controller: the TV shows a QR, the phone scans it and is the pad (help.netflix.com).
 * - AirConsole: a code or QR on the big screen, phones join from the browser (developers.airconsole.com).
 * - Jackbox: a short room code typed on the phone, no app to install (jackbox.tv).
 * - WebRTC data channels without retransmits suit controller state (developer.mozilla.org, RTCDataChannel).
 */

import { z } from "zod";

/** One snapshot of the phone's controls, checked again here: it did not pass through the server. */
export const linkFrameSchema = z
    .object({
        axes: z.array(z.number().finite().min(-1).max(1)).length(4),
        buttons: z.array(z.number().finite().min(0).max(1)).length(17)
    })
    .strict();
export type LinkFrame = z.infer<typeof linkFrameSchema>;

/** A frame as it arrives on the channel, or null where it is not one. */
export function readLinkFrame(data: unknown): LinkFrame | null {
    if (typeof data !== "string" || data.length > 2_000) return null;
    try {
        const parsed = linkFrameSchema.safeParse(JSON.parse(data));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** How long the offer and the answer wait for this device's own addresses. */
const GATHER_MS = 1_500;

function gathered(peer: RTCPeerConnection): Promise<void> {
    return new Promise((resolve) => {
        if (peer.iceGatheringState === "complete") return resolve();
        const timer = setTimeout(resolve, GATHER_MS);
        peer.addEventListener("icegatheringstatechange", () => {
            if (peer.iceGatheringState !== "complete") return;
            clearTimeout(timer);
            resolve();
        });
    });
}

/** The phone's side, or null where the browser has no WebRTC. */
export async function offerLink() {
    if (typeof RTCPeerConnection === "undefined") return null;
    const peer = new RTCPeerConnection();
    // Ordered and never resent: a lost frame is replaced by the next one, and an old one never lands after it
    const channel = peer.createDataChannel("pad", { ordered: true, maxRetransmits: 0 });
    await peer.setLocalDescription(await peer.createOffer());
    await gathered(peer);
    return {
        channel,
        offer: peer.localDescription?.sdp ?? "",
        accept: (sdp: string) => peer.setRemoteDescription({ type: "answer", sdp }),
        close: () => peer.close()
    };
}

/** The game page's side: answers the phone's offer and hands on each valid frame. */
export async function answerLink(sdp: string, onFrame: (frame: LinkFrame) => void) {
    if (typeof RTCPeerConnection === "undefined") return null;
    const peer = new RTCPeerConnection();
    peer.ondatachannel = ({ channel }) => {
        channel.onmessage = (message) => {
            const frame = readLinkFrame(message.data);
            if (frame) onFrame(frame);
        };
    };
    await peer.setRemoteDescription({ type: "offer", sdp });
    await peer.setLocalDescription(await peer.createAnswer());
    await gathered(peer);
    return { answer: peer.localDescription?.sdp ?? "", close: () => peer.close() };
}
