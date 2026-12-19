/**
 * The `device:stream.*` actions: record, go live, change scene and mute a
 * source in OBS Studio or Streamlabs Desktop, over the remote control each
 * already ships with. The connection is opened only while some control holds
 * one of these actions, kept open, and opened again after it drops.
 *
 * OBS Studio: obs-websocket 5 (built into OBS 28+), `ws://host:4455` with the
 * `obswebsocket.json` subprotocol. Hello (op 0) -> Identify (op 1) with
 * authentication = base64(sha256(base64(sha256(password + salt)) + challenge))
 * -> Identified (op 2); then Request (op 6) / RequestResponse (op 7). Close code
 * 4009 is a refused password.
 * https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md
 * GetSceneList's `sceneIndex` counts from the bottom of OBS's scene list
 * (src/utils/Obs_ArrayHelper.cpp), so the list as the person sees it is by
 * `sceneIndex`, highest first.
 *
 * Streamlabs Desktop: its remote control API is JSON-RPC 2.0 over SockJS at
 * `/api` on port 59650 (app/services/api/tcp-server/tcp-server.ts in
 * stream-labs/desktop), reached here through SockJS's raw WebSocket endpoint
 * `/api/websocket`. The first request authenticates with the API token
 * (`auth` on TcpServerService). A getter (`activeSceneId`) is called like a
 * method (rpc-api.ts), and a returned helper carries its `resourceId`, which
 * is the resource of its own methods - `AudioSource.setMuted(muted)`
 * (external-api/audio/audio-source.ts).
 */

"use strict";

const { heldActions } = require("./steps.cjs");

const PREFIX = "device:stream.";
const ACTIONS = ["record", "stream", "scene1", "scene2", "nextScene", "previousScene", "muteSource"];
const PORTS = { obs: 4455, streamlabs: 59650 };
const NAMES = { obs: "OBS Studio", streamlabs: "Streamlabs Desktop" };
const TIMEOUT_MS = 5_000;
/** How soon a connection that could not be made is tried again while a control holds a stream action. */
const RETRY_MS = 15_000;
const MAX_TEXT = 200;

/** Whether any setting holds one of the streaming actions, so the connection is worth keeping. */
function holdsStreamAction(values) {
    return heldActions(values).some((action) => action.startsWith(PREFIX));
}

/** The app the actions drive, as the settings name it. */
function streamApp(values) {
    return values?.streamApp === "streamlabs" ? "streamlabs" : "obs";
}

function text(values, key, max) {
    const value = values?.[key];
    return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "";
}

/**
 * Where to connect, from what was typed: empty is this computer on the app's
 * own port; a host, `host:port` or `ws://host:port` otherwise. Null for
 * anything that is not one.
 */
function streamEndpoint(app, address) {
    const port = PORTS[app] ?? PORTS.obs;
    let typed = typeof address === "string" ? address.trim() : "";
    if (!typed) return { host: "127.0.0.1", port };
    typed = typed.replace(/^wss?:\/\//i, "").replace(/\/.*$/, "");
    const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(\d{1,5}))?$/.exec(typed);
    if (!match) return null;
    const chosen = match[2] ? Number(match[2]) : port;
    if (!Number.isInteger(chosen) || chosen < 1 || chosen > 65_535) return null;
    return { host: match[1], port: chosen };
}

function urlOf(app, endpoint) {
    const base = `ws://${endpoint.host}:${endpoint.port}`;
    return app === "streamlabs" ? `${base}/api/websocket` : base;
}

/** A failure with a code the status line is worded from. */
function failure(code, detail = "") {
    const error = new Error(code);
    error.code = code;
    error.detail = String(detail).slice(0, 100);
    return error;
}

/** The status line under the settings group, in the app's language. */
function statusNote(app, state, locale) {
    const spanish = /^es\b/i.test(locale ?? "");
    const name = NAMES[app] ?? NAMES.obs;
    const where = state.where ?? "";
    const detail = state.detail ?? "";
    const words = {
        connecting: [`Connecting to ${name}...`, `Conectando con ${name}...`, "busy"],
        connected: [`Connected to ${name}.`, `Conectado a ${name}.`, "ok"],
        address: ["That address cannot be reached: type a host and port, like 192.168.1.20:4455.", "Esa dirección no sirve: escribe un equipo y un puerto, como 192.168.1.20:4455.", "error"],
        unreachable: [
            app === "streamlabs" ? `${name} is not answering at ${where}. Open it and turn on Remote Control.` : `${name} is not answering at ${where}. Open it and turn on its WebSocket server.`,
            app === "streamlabs" ? `${name} no responde en ${where}. Ábrelo y activa el control remoto.` : `${name} no responde en ${where}. Ábrelo y activa su servidor WebSocket.`,
            "error"
        ],
        secret: [`${name} asks for ${app === "streamlabs" ? "its API token" : "a password"}: type it in Password or API token.`, `${name} pide ${app === "streamlabs" ? "su token de la API" : "una contraseña"}: escríbelo en Contraseña o token de la API.`, "error"],
        auth: [`${name} refused the ${app === "streamlabs" ? "API token" : "password"}.`, `${name} rechazó ${app === "streamlabs" ? "el token de la API" : "la contraseña"}.`, "error"],
        sceneUnset: ["That scene button has no scene name yet: type it under Scene 1 or Scene 2.", "Ese botón de escena aún no tiene nombre: escríbelo en Escena 1 o Escena 2.", "warn"],
        sceneMissing: [`${name} has no scene called "${detail}".`, `${name} no tiene ninguna escena llamada "${detail}".`, "warn"],
        noScenes: [`${name} has no scenes to move between.`, `${name} no tiene escenas entre las que moverse.`, "warn"],
        sourceUnset: ["Type the source to mute under Source to mute.", "Escribe la fuente en Fuente que silenciar.", "warn"],
        sourceMissing: [`${name} has no audio source called "${detail}".`, `${name} no tiene ninguna fuente de audio llamada "${detail}".`, "warn"],
        refused: [`${name} did not do that: ${detail || "it gave no reason"}.`, `${name} no lo hizo: ${detail || "no dio motivo"}.`, "warn"]
    };
    const [en, es, tone] = words[state.code] ?? words.refused;
    return { tone, text: (spanish ? es : en).slice(0, MAX_TEXT) };
}

/** Waits for one message that `pick` accepts, or the socket closing, or the time running out. */
function socketSession(socket, timeoutMs) {
    const waiting = new Set();
    let closed = null;
    socket.addEventListener("message", (event) => {
        let data;
        try {
            data = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8"));
        } catch {
            return;
        }
        for (const wait of [...waiting]) {
            if (wait.pick(data)) {
                waiting.delete(wait);
                wait.done(data);
            }
        }
    });
    const end = (code) => {
        if (closed !== null) return;
        closed = code;
        for (const wait of [...waiting]) wait.fail(code);
        waiting.clear();
    };
    socket.addEventListener("close", (event) => end(event?.code ?? 1006));
    socket.addEventListener("error", () => end(1006));
    return {
        get closed() {
            return closed !== null;
        },
        next(pick) {
            if (closed !== null) return Promise.reject(failure("unreachable"));
            return new Promise((resolve, reject) => {
                const wait = {
                    pick,
                    done: (data) => {
                        clearTimeout(timer);
                        resolve(data);
                    },
                    fail: (code) => {
                        clearTimeout(timer);
                        reject(failure(code === 4009 ? "auth" : "unreachable"));
                    }
                };
                const timer = setTimeout(() => {
                    waiting.delete(wait);
                    reject(failure("unreachable"));
                }, timeoutMs);
                timer.unref?.();
                waiting.add(wait);
            });
        },
        close() {
            try {
                socket.close();
            } catch {
                // Already closed.
            }
            end(1000);
        }
    };
}

function opened(socket, timeoutMs) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(failure("unreachable")), timeoutMs);
        timer.unref?.();
        socket.addEventListener("open", () => {
            clearTimeout(timer);
            resolve();
        });
        socket.addEventListener("error", () => {
            clearTimeout(timer);
            reject(failure("unreachable"));
        });
        socket.addEventListener("close", (event) => {
            clearTimeout(timer);
            reject(failure(event?.code === 4009 ? "auth" : "unreachable"));
        });
    });
}

/** An identified obs-websocket 5 connection: `request(type, data)` answers the response's data or throws. */
async function connectObs({ WebSocketImpl, createHash, url, secret, timeoutMs }) {
    const socket = new WebSocketImpl(url, ["obswebsocket.json"]);
    const session = socketSession(socket, timeoutMs);
    const hello = session.next((message) => message?.op === 0);
    hello.catch(() => undefined);
    try {
        await opened(socket, timeoutMs);
        const greeting = await hello;
        const identify = { rpcVersion: 1, eventSubscriptions: 0 };
        const challenge = greeting?.d?.authentication;
        if (challenge && typeof challenge.challenge === "string" && typeof challenge.salt === "string") {
            if (!secret) throw failure("secret");
            const sha = (value) => createHash("sha256").update(value).digest("base64");
            identify.authentication = sha(sha(secret + challenge.salt) + challenge.challenge);
        }
        const identified = session.next((message) => message?.op === 2);
        identified.catch(() => undefined);
        socket.send(JSON.stringify({ op: 1, d: identify }));
        await identified;
    } catch (error) {
        session.close();
        throw error;
    }
    let next = 1;
    return {
        get closed() {
            return session.closed;
        },
        close: () => session.close(),
        async request(requestType, requestData) {
            const requestId = String(next++);
            const answer = session.next((message) => message?.op === 7 && message?.d?.requestId === requestId);
            socket.send(JSON.stringify({ op: 6, d: { requestType, requestId, ...(requestData ? { requestData } : {}) } }));
            const reply = await answer;
            const status = reply?.d?.requestStatus;
            if (status?.result !== true) {
                const error = failure(status?.code === 600 ? "notFound" : "refused", status?.comment ?? "");
                throw error;
            }
            return reply.d.responseData ?? {};
        }
    };
}

/** An authenticated Streamlabs Desktop connection: `request(resource, method, args)` answers the result or throws. */
async function connectStreamlabs({ WebSocketImpl, url, secret, timeoutMs }) {
    if (!secret) throw failure("secret");
    const socket = new WebSocketImpl(url);
    const session = socketSession(socket, timeoutMs);
    let next = 1;
    const request = async (resource, method, args = []) => {
        const id = next++;
        const answer = session.next((message) => message?.id === id);
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params: { resource, args } }));
        const reply = await answer;
        if (reply?.error) throw failure(resource === "TcpServerService" && method === "auth" ? "auth" : "refused", reply.error.message ?? "");
        return reply?.result;
    };
    try {
        await opened(socket, timeoutMs);
        if ((await request("TcpServerService", "auth", [secret])) !== true) throw failure("auth");
    } catch (error) {
        session.close();
        throw error;
    }
    return {
        get closed() {
            return session.closed;
        },
        close: () => session.close(),
        request
    };
}

/** The scene `step` places from the current one, in the order the person sees them (wrapping). */
function steppedScene(names, current, step) {
    if (names.length === 0) return null;
    const at = names.indexOf(current);
    if (at === -1) return names[0];
    return names[(at + step + names.length) % names.length];
}

async function runObs(link, action, values) {
    switch (action) {
        case "record":
            return link.request("ToggleRecord");
        case "stream":
            return link.request("ToggleStream");
        case "scene1":
        case "scene2": {
            const sceneName = text(values, action === "scene1" ? "streamScene1" : "streamScene2", 100);
            if (!sceneName) throw failure("sceneUnset");
            return link.request("SetCurrentProgramScene", { sceneName }).catch((error) => {
                throw error.code === "notFound" ? failure("sceneMissing", sceneName) : error;
            });
        }
        case "nextScene":
        case "previousScene": {
            const list = await link.request("GetSceneList");
            const scenes = Array.isArray(list?.scenes) ? list.scenes.filter((scene) => typeof scene?.sceneName === "string") : [];
            const names = scenes.sort((a, b) => (Number(b.sceneIndex) || 0) - (Number(a.sceneIndex) || 0)).map((scene) => scene.sceneName);
            const sceneName = steppedScene(names, list?.currentProgramSceneName, action === "nextScene" ? 1 : -1);
            if (sceneName === null) throw failure("noScenes");
            return link.request("SetCurrentProgramScene", { sceneName });
        }
        case "muteSource": {
            const inputName = text(values, "streamSource", 100);
            if (!inputName) throw failure("sourceUnset");
            return link.request("ToggleInputMute", { inputName }).catch((error) => {
                throw error.code === "notFound" ? failure("sourceMissing", inputName) : error;
            });
        }
    }
    throw failure("refused", action);
}

async function runStreamlabs(link, action, values) {
    switch (action) {
        case "record":
            return link.request("StreamingService", "toggleRecording");
        case "stream":
            return link.request("StreamingService", "toggleStreaming");
        case "scene1":
        case "scene2":
        case "nextScene":
        case "previousScene": {
            const listed = await link.request("ScenesService", "getScenes");
            const scenes = Array.isArray(listed) ? listed.filter((scene) => typeof scene?.id === "string" && typeof scene?.name === "string") : [];
            let scene;
            if (action === "scene1" || action === "scene2") {
                const name = text(values, action === "scene1" ? "streamScene1" : "streamScene2", 100);
                if (!name) throw failure("sceneUnset");
                scene = scenes.find((item) => item.name === name);
                if (!scene) throw failure("sceneMissing", name);
            } else {
                const active = await link.request("ScenesService", "activeSceneId");
                const id = steppedScene(scenes.map((item) => item.id), active, action === "nextScene" ? 1 : -1);
                if (id === null) throw failure("noScenes");
                scene = scenes.find((item) => item.id === id);
            }
            return link.request("ScenesService", "makeSceneActive", [scene.id]);
        }
        case "muteSource": {
            const name = text(values, "streamSource", 100);
            if (!name) throw failure("sourceUnset");
            const sources = await link.request("AudioService", "getSources");
            const source = Array.isArray(sources) ? sources.find((item) => item?.name === name && typeof item?.resourceId === "string") : null;
            if (!source) throw failure("sourceMissing", name);
            return link.request(source.resourceId, "setMuted", [source.muted !== true]);
        }
    }
    throw failure("refused", action);
}

/**
 * The connection to the streaming app. `configure(values, locale)` follows the
 * settings (connecting while a control holds a stream action, so the page can
 * say whether it works); `run(id)` does one action; `note()` is the status
 * line for the settings group, or null with no stream action in use.
 */
function createStreamControl({ WebSocketImpl = globalThis.WebSocket, createHash = require("node:crypto").createHash, timeoutMs = TIMEOUT_MS, retryMs = RETRY_MS, onNote = () => undefined, log = () => undefined } = {}) {
    let values = {};
    let locale = "en-US";
    let key = "";
    let link = null;
    let linking = null;
    let state = null;
    let retry = null;
    let queue = Promise.resolve();

    const target = () => {
        const app = streamApp(values);
        return { app, endpoint: streamEndpoint(app, values.streamAddress), secret: text(values, "streamSecret", 200) };
    };
    const show = (next) => {
        state = next;
        onNote(note());
    };
    function note() {
        if (!state || !holdsStreamAction(values)) return null;
        return statusNote(streamApp(values), state, locale);
    }
    const drop = () => {
        link?.close();
        link = null;
        linking = null;
        if (retry !== null) clearTimeout(retry);
        retry = null;
    };

    function connect() {
        if (link && !link.closed) return Promise.resolve(link);
        if (linking) return linking;
        const { app, endpoint, secret } = target();
        if (!endpoint) {
            show({ code: "address" });
            return Promise.reject(failure("address"));
        }
        if (!WebSocketImpl) {
            show({ code: "refused", detail: "no WebSocket in this app" });
            return Promise.reject(failure("refused"));
        }
        const where = `${endpoint.host}:${endpoint.port}`;
        const url = urlOf(app, endpoint);
        const wanted = key;
        show({ code: "connecting" });
        const attempt = (app === "streamlabs" ? connectStreamlabs : connectObs)({ WebSocketImpl, createHash, url, secret, timeoutMs }).then(
            (made) => {
                if (wanted !== key) {
                    made.close();
                    throw failure("unreachable");
                }
                link = made;
                linking = null;
                show({ code: "connected" });
                return made;
            },
            (error) => {
                if (wanted !== key) throw error;
                linking = null;
                const code = error?.code ?? "unreachable";
                show({ code, where });
                // A refused password waits for a new one; an app that is not open yet is tried again.
                if (code === "unreachable" && holdsStreamAction(values) && retry === null) {
                    retry = setTimeout(() => {
                        retry = null;
                        if (holdsStreamAction(values) && wanted === key) connect().catch(() => undefined);
                    }, retryMs);
                    retry.unref?.();
                }
                throw error;
            }
        );
        linking = attempt;
        return attempt;
    }

    return {
        note,
        configure(next, nextLocale) {
            values = next ?? {};
            if (typeof nextLocale === "string" && nextLocale) locale = nextLocale;
            const { app, endpoint, secret } = target();
            const nextKey = JSON.stringify([app, endpoint, secret]);
            const changed = nextKey !== key;
            key = nextKey;
            if (!holdsStreamAction(values)) {
                drop();
                if (state !== null) show(null);
                return;
            }
            if (changed) drop();
            if (changed || !link) connect().catch(() => undefined);
            else onNote(note());
        },
        run(id) {
            const action = typeof id === "string" && id.startsWith(PREFIX) ? id.slice(PREFIX.length) : "";
            const job = queue.then(async () => {
                if (!ACTIONS.includes(action)) throw failure("refused", id);
                const made = await connect();
                const app = streamApp(values);
                try {
                    await (app === "streamlabs" ? runStreamlabs(made, action, values) : runObs(made, action, values));
                    if (state?.code !== "connected") show({ code: "connected" });
                } catch (error) {
                    if (made.closed) link = null;
                    show({ code: error?.code === "notFound" ? "refused" : (error?.code ?? "refused"), detail: error?.detail ?? "" });
                    throw error;
                }
            });
            queue = job.catch((error) => log("warn", `${NAMES[streamApp(values)]} did not run ${action || id}: ${error?.code ?? error}`));
            return job.then(
                () => ({ ok: true }),
                (error) => ({ ok: false, error: error?.code ?? "failed" })
            );
        },
        close() {
            drop();
        }
    };
}

module.exports = { createStreamControl, streamEndpoint, statusNote, holdsStreamAction, steppedScene, PREFIX };
