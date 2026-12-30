// The Stream 100's OBS Studio / Streamlabs Desktop actions, against fake apps
// that speak each one's protocol as its documentation and source describe it.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createStreamControl, streamEndpoint, steppedScene } = require("../hercules-stream100/any/stream-control.cjs");

const sha = (value) => createHash("sha256").update(value).digest("base64");

/** A WebSocket whose other end is `serve(message, socket)`; `socket.reply(obj)` answers, `socket.shut(code)` closes. */
function fakeSockets(serve, { onOpen = () => undefined, refuse = false } = {}) {
    const made = [];
    class FakeSocket {
        constructor(url, protocols) {
            this.url = url;
            this.protocols = protocols;
            this.sent = [];
            this.listeners = {};
            made.push(this);
            setImmediate(() => {
                if (refuse) {
                    this.emit("error", {});
                    this.emit("close", { code: 1006 });
                    return;
                }
                this.emit("open", {});
                onOpen(this);
            });
        }
        addEventListener(type, listener) {
            (this.listeners[type] ??= []).push(listener);
        }
        emit(type, event) {
            for (const listener of this.listeners[type] ?? []) listener(event);
        }
        send(text) {
            const message = JSON.parse(text);
            this.sent.push(message);
            setImmediate(() => serve(message, this));
        }
        reply(message) {
            this.emit("message", { data: JSON.stringify(message) });
        }
        shut(code) {
            this.emit("close", { code });
        }
        close() {
            this.shut(1000);
        }
    }
    return { FakeSocket, made };
}

/** OBS with a password, three scenes (top to bottom: Live, Break, End) and a mic input. */
function fakeObs(password, log) {
    const challenge = "c-123";
    const salt = "s-456";
    let program = "Break";
    const answer = (socket, d, result = true, responseData = undefined, code = 100) => socket.reply({ op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result, code }, ...(responseData ? { responseData } : {}) } });
    return fakeSockets(
        (message, socket) => {
            if (message.op === 1) {
                if (message.d.authentication !== sha(sha(password + salt) + challenge)) return socket.shut(4009);
                assert.equal(message.d.rpcVersion, 1);
                return socket.reply({ op: 2, d: { negotiatedRpcVersion: 1 } });
            }
            if (message.op !== 6) return;
            const d = message.d;
            log.push([d.requestType, d.requestData ?? null]);
            if (d.requestType === "GetSceneList")
                return answer(socket, d, true, { currentProgramSceneName: program, scenes: [{ sceneName: "End", sceneIndex: 0 }, { sceneName: "Break", sceneIndex: 1 }, { sceneName: "Live", sceneIndex: 2 }] });
            if (d.requestType === "SetCurrentProgramScene") {
                if (!["Live", "Break", "End"].includes(d.requestData.sceneName)) return answer(socket, d, false, undefined, 600);
                program = d.requestData.sceneName;
            }
            if (d.requestType === "ToggleInputMute" && d.requestData.inputName !== "Mic/Aux") return answer(socket, d, false, undefined, 600);
            answer(socket, d);
        },
        { onOpen: (socket) => socket.reply({ op: 0, d: { rpcVersion: 1, authentication: { challenge, salt } } }) }
    );
}

const flush = () => new Promise((done) => setTimeout(done, 5));

/** Waits until the connection note reads `text`, and fails with what it reads instead. */
async function says(control, text) {
    for (let waited = 0; waited < 2000 && control.note()?.text !== text; waited += 5) await flush();
    assert.equal(control.note()?.text, text);
}

/** Waits until the connection note reads `tone`: the handshake hashes, and a busy runner takes longer than a fixed sleep. */
async function settled(control, tone) {
    for (let waited = 0; waited < 2000 && control.note()?.tone !== tone; waited += 5) await flush();
}

test("an address reads as this computer, a host, host:port or ws://host:port, and nothing else", () => {
    assert.deepEqual(streamEndpoint("obs", ""), { host: "127.0.0.1", port: 4455 });
    assert.deepEqual(streamEndpoint("streamlabs", " "), { host: "127.0.0.1", port: 59650 });
    assert.deepEqual(streamEndpoint("obs", "ws://192.168.1.20:4460/"), { host: "192.168.1.20", port: 4460 });
    assert.deepEqual(streamEndpoint("obs", "studio.lan"), { host: "studio.lan", port: 4455 });
    for (const bad of ["a b", "host:0", "host:70000", "-x", "x;rm"]) assert.equal(streamEndpoint("obs", bad), null, bad);
});

test("next and previous wrap around the scenes", () => {
    assert.equal(steppedScene(["a", "b", "c"], "c", 1), "a");
    assert.equal(steppedScene(["a", "b", "c"], "a", -1), "c");
    assert.equal(steppedScene(["a"], "gone", 1), "a");
    assert.equal(steppedScene([], "a", 1), null);
});

test("OBS: identifies with the password, then records, changes scene in the order OBS lists them, and mutes the source", async () => {
    const log = [];
    const { FakeSocket, made } = fakeObs("hunter2", log);
    const notes = [];
    const control = createStreamControl({ WebSocketImpl: FakeSocket, onNote: (note) => notes.push(note) });
    const values = { button1: "device:stream.record", streamSecret: "hunter2", streamScene1: "Live", streamSource: "Mic/Aux" };
    control.configure(values, "en-US");
    await settled(control, "ok");
    assert.equal(made[0].url, "ws://127.0.0.1:4455");
    assert.deepEqual(made[0].protocols, ["obswebsocket.json"]);
    assert.deepEqual(control.note(), { tone: "ok", text: "Connected to OBS Studio." });
    assert.deepEqual(await control.run("device:stream.record"), { ok: true });
    assert.deepEqual(await control.run("device:stream.nextScene"), { ok: true });
    assert.deepEqual(await control.run("device:stream.scene1"), { ok: true });
    assert.deepEqual(await control.run("device:stream.previousScene"), { ok: true });
    assert.deepEqual(await control.run("device:stream.muteSource"), { ok: true });
    assert.deepEqual(log.filter(([type]) => type !== "GetSceneList"), [
        ["ToggleRecord", null],
        ["SetCurrentProgramScene", { sceneName: "End" }],
        ["SetCurrentProgramScene", { sceneName: "Live" }],
        ["SetCurrentProgramScene", { sceneName: "End" }],
        ["ToggleInputMute", { inputName: "Mic/Aux" }]
    ]);
    assert.equal(made.length, 1, "one connection serves every action");
    control.close();
});

test("OBS: a wrong password, a missing one and an unknown scene are each said plainly", async () => {
    const log = [];
    const wrong = fakeObs("right", log);
    const control = createStreamControl({ WebSocketImpl: wrong.FakeSocket, retryMs: 60_000 });
    control.configure({ button1: "device:stream.stream", streamSecret: "wrong" }, "es-ES");
    await says(control, "OBS Studio rechazó la contraseña.");
    assert.deepEqual(control.note(), { tone: "error", text: "OBS Studio rechazó la contraseña." });
    control.configure({ button1: "device:stream.stream" }, "en-US");
    await says(control, "OBS Studio asks for a password: type it in Password or API token.");
    control.configure({ button1: "device:stream.scene2", streamSecret: "right", streamScene2: "Nope" }, "en-US");
    await flush();
    assert.deepEqual(await control.run("device:stream.scene2"), { ok: false, error: "sceneMissing" });
    assert.deepEqual(control.note(), { tone: "warn", text: 'OBS Studio has no scene called "Nope".' });
    control.close();
});

test("nothing connects while no control holds a stream action, and an app that is not open is named with its address", async () => {
    const closed = fakeSockets(() => undefined, { refuse: true });
    const control = createStreamControl({ WebSocketImpl: closed.FakeSocket, retryMs: 60_000 });
    control.configure({ button1: "call.mic", streamAddress: "10.0.0.5" }, "en-US");
    await flush();
    assert.equal(closed.made.length, 0);
    assert.equal(control.note(), null);
    control.configure({ button1: "device:stream.record", streamAddress: "10.0.0.5" }, "en-US");
    await says(control, "OBS Studio is not answering at 10.0.0.5:4455. Open it and turn on its WebSocket server.");
    control.configure({ button1: "device:stream.record", streamAddress: "bad address" }, "en-US");
    assert.equal(control.note().tone, "error");
    control.close();
});

test("Streamlabs: authenticates with the token, then toggles, switches scenes by name and mutes through the source's own resource", async () => {
    const calls = [];
    const scenes = [
        { _type: "HELPER", resourceId: 'Scene["a"]', id: "a", name: "Live" },
        { _type: "HELPER", resourceId: 'Scene["b"]', id: "b", name: "Break" }
    ];
    let active = "a";
    const { FakeSocket, made } = fakeSockets((message, socket) => {
        const { resource, args } = message.params;
        calls.push([resource, message.method, args]);
        const reply = (result) => socket.reply({ jsonrpc: "2.0", id: message.id, result });
        if (message.method === "auth") return args[0] === "tok" ? reply(true) : socket.reply({ jsonrpc: "2.0", id: message.id, error: { code: -32600, message: "Invalid token" } });
        if (message.method === "getScenes") return reply(scenes);
        if (message.method === "activeSceneId") return reply(active);
        if (message.method === "makeSceneActive") {
            active = args[0];
            return reply(true);
        }
        if (message.method === "getSources") return reply([{ _type: "HELPER", resourceId: 'AudioSource["mic"]', sourceId: "mic", name: "Mic", muted: false }]);
        reply(null);
    });
    const control = createStreamControl({ WebSocketImpl: FakeSocket });
    control.configure({ button1: "device:stream.record", streamApp: "streamlabs", streamSecret: "tok", streamScene1: "Break", streamSource: "Mic" }, "en-US");
    await settled(control, "ok");
    assert.equal(made[0].url, "ws://127.0.0.1:59650/api/websocket");
    assert.deepEqual(control.note(), { tone: "ok", text: "Connected to Streamlabs Desktop." });
    for (const action of ["record", "stream", "scene1", "nextScene", "muteSource"]) assert.deepEqual(await control.run(`device:stream.${action}`), { ok: true }, action);
    assert.deepEqual(
        calls.filter(([, method]) => !["getScenes", "activeSceneId", "getSources"].includes(method)),
        [
            ["TcpServerService", "auth", ["tok"]],
            ["StreamingService", "toggleRecording", []],
            ["StreamingService", "toggleStreaming", []],
            ["ScenesService", "makeSceneActive", ["b"]],
            ["ScenesService", "makeSceneActive", ["a"]],
            ['AudioSource["mic"]', "setMuted", [true]]
        ]
    );
    control.configure({ button1: "device:stream.record", streamApp: "streamlabs", streamSecret: "bad" }, "en-US");
    await says(control, "Streamlabs Desktop refused the API token.");
    control.close();
});
