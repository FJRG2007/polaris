/**
 * The pure half of the bridge: translating between the camera relay's WebRTC
 * signalling and the Matter server's camera API.
 *
 * Sources: go2rtc's "go2rtc" WebRTC source format (internal/webrtc/client.go,
 * v1.9.15: `webrtc/offer`, `webrtc/answer` and `webrtc/candidate` messages over
 * one WebSocket, an offer of recvonly video, recvonly audio and a sendonly audio
 * for the camera's speaker), and the OHF Matter.js server's camera API
 * (docs/websockets_api.md, schema 14: `camera_start_stream` with `sdp`,
 * `talkback` and `client_session_key`, `webrtc_callback` events, and
 * `camera_provide_ice_candidates`).
 *
 * Kept free of sockets so every translation can be asserted in a test.
 */

/** Matter cluster ids (Matter 1.5 Application Cluster spec). */
export const WEBRTC_PROVIDER_CLUSTER = 0x0553;

/**
 * One message from the relay, or null for anything that is not one of the two
 * it sends. go2rtc sends a candidate as the bare `candidate:...` line.
 *
 * @param {string} text
 * @returns {{ type: "offer", sdp: string } | { type: "candidate", candidate: string } | null}
 */
export function parseRelayMessage(text) {
    let message;
    try {
        message = JSON.parse(text);
    } catch {
        return null;
    }
    if (!message || typeof message !== "object" || typeof message.value !== "string") return null;
    if (message.type === "webrtc/offer" && message.value.startsWith("v=0")) {
        return { type: "offer", sdp: message.value };
    }
    if (message.type === "webrtc/candidate" && message.value.length <= 1024) {
        return { type: "candidate", candidate: message.value };
    }
    return null;
}

/**
 * The first media section's id in an offer, which every candidate the relay
 * trickles is filed under: the offer bundles all of its sections on one
 * transport, so one section's id names the transport for all of them.
 *
 * @param {string} sdp
 * @returns {string}
 */
export function firstMid(sdp) {
    const match = /^a=mid:(\S+)/m.exec(sdp);
    return match ? match[1] : "0";
}

/**
 * The `camera_start_stream` arguments for the relay's offer.
 *
 * Talkback is asked for only when the camera states it can play audio:
 * otherwise the server rewrites the offer's sending audio section so it does
 * not send, which is the honest answer for a camera with no speaker.
 *
 * @param {{ nodeId: number, endpointId: number }} target
 * @param {string} sdp
 * @param {string} key
 * @param {boolean} talk
 */
export function startStreamArgs(target, sdp, key, talk) {
    return {
        node_id: target.nodeId,
        endpoint_id: target.endpointId,
        stream_usage: "LiveView",
        sdp,
        talkback: talk,
        client_session_key: key
    };
}

/**
 * @param {{ nodeId: number, endpointId: number }} target
 * @param {string} key
 * @param {string} candidate
 * @param {string} mid
 */
export function candidateArgs(target, key, candidate, mid) {
    return {
        node_id: target.nodeId,
        endpoint_id: target.endpointId,
        client_session_key: key,
        ice_candidates: [{ candidate, sdpMid: mid, sdpMLineIndex: 0 }]
    };
}

/**
 * What one Matter server event means for the relay's session with this key:
 * messages to send it, `end` when the session is over, or null when the event
 * belongs to somebody else.
 *
 * @param {unknown} frame
 * @param {string} key
 * @returns {{ send: Array<{ type: string, value: string }> } | "end" | null}
 */
export function relayMessagesFor(frame, key) {
    if (!frame || typeof frame !== "object") return null;
    const { event, data } = /** @type {{ event?: unknown, data?: any }} */ (frame);
    if (!data || data.client_session_key !== key) return null;
    if (event === "camera_session_ended") return "end";
    if (event !== "webrtc_callback") return null;
    if (data.event_type === "end") return "end";
    if (data.event_type === "answer" && typeof data.data?.sdp === "string") {
        return { send: [{ type: "webrtc/answer", value: data.data.sdp }] };
    }
    if (data.event_type === "ice_candidates" && Array.isArray(data.data?.ice_candidates)) {
        return {
            send: data.data.ice_candidates
                .filter((entry) => typeof entry?.candidate === "string" && entry.candidate !== "")
                .map((entry) => ({ type: "webrtc/candidate", value: entry.candidate }))
        };
    }
    return null;
}

/**
 * The endpoint a commissioned node streams from: the first one that carries
 * the WebRTC Transport Provider cluster. Null for a node that is not a camera.
 * Attributes are keyed `endpoint/cluster/attribute`.
 *
 * @param {Record<string, unknown> | undefined} attributes
 * @returns {number | null}
 */
export function cameraEndpoint(attributes) {
    const endpoints = Object.keys(attributes ?? {})
        .map((path) => path.split("/").map(Number))
        .filter(
            ([endpoint, cluster]) =>
                cluster === WEBRTC_PROVIDER_CLUSTER && Number.isInteger(endpoint)
        )
        .map(([endpoint]) => endpoint);
    return endpoints.length > 0 ? Math.min(...endpoints) : null;
}

/**
 * Whether a camera can play what it is sent, as Home Assistant reads it: the
 * Speaker feature and a half- or full-duplex `TwoWayTalkSupport`. An absent
 * statement is no.
 *
 * @param {{ features?: unknown, audio?: { two_way_talk_support?: unknown } } | null | undefined} capabilities
 */
export function canTalk(capabilities) {
    const features = Array.isArray(capabilities?.features) ? capabilities.features : [];
    const support = capabilities?.audio?.two_way_talk_support;
    return features.includes("Speaker") && (support === "HalfDuplex" || support === "FullDuplex");
}

/**
 * The Matter server's own reason for a failed commissioning, as one word the
 * screen turns into a sentence. Anything it did not name is `failed`.
 *
 * @param {unknown} reason
 */
export function commissionRefusal(reason) {
    const known = [
        "thread-only",
        "not-discovered",
        "passcode-mismatch",
        "invalid-payload",
        "attestation-rejected",
        "timeout"
    ];
    return typeof reason === "string" && known.includes(reason) ? reason : "failed";
}

/**
 * The camera a relay path names: `/cameras/<node>/<endpoint>/webrtc`.
 *
 * @param {string} pathname
 * @returns {{ nodeId: number, endpointId: number, rest: string } | null}
 */
export function cameraPath(pathname) {
    const match = /^\/cameras\/(\d{1,20})\/(\d{1,5})(\/[a-z]*)?$/.exec(pathname);
    if (!match) return null;
    const nodeId = Number(match[1]);
    const endpointId = Number(match[2]);
    if (!Number.isSafeInteger(nodeId) || endpointId > 0xfffe) return null;
    return { nodeId, endpointId, rest: match[3] ?? "" };
}

/** Clusters the bridge hands to Polaris for a paired device; the rest of what a
 *  node reports is not Polaris's to read. Cluster 0x28 (basic information) is
 *  only read from the root endpoint. */
const NODE_CLUSTERS = new Set([
    0x1d, 0x28, 0x2f, 0x39, 0x06, 0x08, 0x300, 0x3b,
    // Sensors: contact and leak, smoke and CO, temperature, humidity, occupancy.
    0x45, 0x5c, 0x402, 0x405, 0x406
]);

/**
 * A node's attributes cut down to what a device screen needs: every key is
 * `<endpoint>/<cluster>/<attribute>`.
 *
 * @param {Record<string, unknown> | undefined} attributes
 * @returns {Record<string, unknown>}
 */
export function nodeAttributes(attributes) {
    /** @type {Record<string, unknown>} */
    const kept = {};
    for (const [path, value] of Object.entries(attributes ?? {})) {
        const [endpoint, cluster] = path.split("/").map(Number);
        if (!Number.isInteger(endpoint) || !NODE_CLUSTERS.has(cluster)) continue;
        if (cluster === 0x28 && endpoint !== 0) continue;
        kept[path] = value;
    }
    return kept;
}

/**
 * The node whose devices a server event changes, or null for an event that
 * changes nothing Polaris reads: a press, a node coming, going or changing as a
 * whole, or an attribute of one of the clusters above.
 *
 * @param {any} frame An event frame as the server sends it.
 * @returns {number | null}
 */
export function changedNode(frame) {
    const data = frame?.data;
    let node = null;
    if (frame?.event === "attribute_updated" && Array.isArray(data)) {
        const cluster = Number(String(data[1]).split("/")[1]);
        if (NODE_CLUSTERS.has(cluster)) node = data[0];
    } else if (frame?.event === "node_event" || frame?.event === "node_updated") {
        node = data?.node_id;
    } else if (frame?.event === "node_removed") {
        node = data;
    }
    return Number.isSafeInteger(node) ? node : null;
}

/**
 * The node a path names: `/nodes/<node>` and what follows it.
 *
 * @param {string} pathname
 * @returns {{ nodeId: number, rest: string } | null}
 */
export function nodePath(pathname) {
    const match = /^\/nodes\/(\d{1,20})(\/[a-z]*)?$/.exec(pathname);
    if (!match) return null;
    const nodeId = Number(match[1]);
    if (!Number.isSafeInteger(nodeId)) return null;
    return { nodeId, rest: match[2] ?? "" };
}

/** What Polaris may send a device: on/off, level and color, by cluster. */
const DEVICE_COMMANDS = {
    6: ["Off", "On", "Toggle"],
    8: ["MoveToLevelWithOnOff"],
    768: ["MoveToColorTemperature", "MoveToHueAndSaturation"]
};

/**
 * The Matter server's own arguments for one command to one device, or null for
 * anything outside the list above. The payload is numbers only.
 *
 * @param {number} nodeId
 * @param {unknown} body
 * @returns {Record<string, unknown> | null}
 */
export function deviceCommandArgs(nodeId, body) {
    const given = /** @type {Record<string, unknown> | null} */ (body);
    const endpoint = given?.endpointId;
    const cluster = given?.cluster;
    const name = given?.command;
    if (!Number.isInteger(endpoint) || /** @type {number} */ (endpoint) < 0) return null;
    if (typeof cluster !== "number" || typeof name !== "string") return null;
    const allowed = /** @type {Record<number, string[]>} */ (DEVICE_COMMANDS)[cluster];
    if (!allowed?.includes(name)) return null;
    /** @type {Record<string, number>} */
    const payload = {};
    const typed = given?.payload;
    if (typed && typeof typed === "object") {
        for (const [key, value] of Object.entries(typed)) {
            if (
                !/^[A-Za-z]{1,40}$/.test(key) ||
                typeof value !== "number" ||
                !Number.isFinite(value)
            )
                return null;
            payload[key] = value;
        }
    }
    return {
        node_id: nodeId,
        endpoint_id: endpoint,
        cluster_id: cluster,
        command_name: name,
        payload
    };
}

/**
 * One press on a remote, from the Matter server's `node_event` frame: only the
 * Switch cluster's initial, long and multi-press events, which are the buttons.
 * Release and ongoing events are not presses.
 *
 * @param {any} frame
 * @returns {{ nodeId: number, press: { number: number, endpointId: number, event: number, count: number, at: number } } | null}
 */
export function switchPress(frame) {
    if (frame?.event !== "node_event") return null;
    const data = frame.data;
    if (!data || data.cluster_id !== 0x3b) return null;
    const event = data.event_id;
    // 1 InitialPress, 2 LongPress, 6 MultiPressComplete.
    if (event !== 1 && event !== 2 && event !== 6) return null;
    const number = data.event_number;
    if (!Number.isSafeInteger(data.node_id) || !Number.isSafeInteger(number)) return null;
    const count = Number(data.data?.totalNumberOfPressesCounted ?? 1);
    return {
        nodeId: data.node_id,
        press: {
            number,
            endpointId: Number(data.endpoint_id),
            event,
            count: Number.isInteger(count) && count > 0 ? count : 1,
            at: pressTime(data, Date.now())
        }
    };
}

/** How far a device's own clock may be from the bridge's and still be believed. */
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/**
 * When a press happened: the device's own epoch time (timestamp type 1) when
 * it has one that agrees with the bridge's clock, or when the bridge heard it.
 * A system timestamp (type 0) counts from the device's boot, not from 1970.
 *
 * @param {{ timestamp?: unknown, timestamp_type?: unknown }} data
 * @param {number} now
 * @returns {number}
 */
export function pressTime(data, now) {
    if (data.timestamp_type !== 1) return now;
    const stamp = Number(data.timestamp);
    if (!Number.isFinite(stamp) || Math.abs(stamp - now) > CLOCK_SKEW_MS) return now;
    return stamp;
}

/**
 * Whether a pairing code names a device that is reachable only through a
 * Thread border router: its QR says it cannot be found on the network. A
 * manual code carries no such statement, so it is never called that.
 *
 * @param {{ discovery_capabilities?: unknown } | null | undefined} payload
 */
export function threadOnly(payload) {
    const found = payload?.discovery_capabilities;
    if (typeof found === "number") return found !== 0 && (found & 4) === 0;
    if (!Array.isArray(found) || found.length === 0) return false;
    return !found.some((item) =>
        typeof item === "number" ? item === 4 : /on.?network/i.test(String(item))
    );
}
