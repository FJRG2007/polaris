// Ask the build, while it is in one of its stages, what it is running and what it holds.
import { readdirSync, readFileSync } from "node:fs";

const [folder, wanted] = process.argv.slice(2);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (...words) => console.log("[observe]", new Date().toISOString().slice(11, 19), ...words);

let pid = 0;
while (!pid) {
    for (const name of readdirSync(folder).filter((one) => one.startsWith("stage-server-"))) {
        if (readFileSync(`${folder}/${name}`, "utf8").includes(wanted)) pid = Number(name.split("-").at(-1));
    }
    if (!pid) await sleep(250);
}
say("attaching to", pid);
process.kill(pid, "SIGUSR1");
let target;
for (let look = 0; look < 240 && !target; look++) {
    target = await fetch("http://127.0.0.1:9229/json/list")
        .then((said) => said.json())
        .then((list) => list[0]?.webSocketDebuggerUrl)
        .catch(() => undefined);
    if (!target) await sleep(500);
}
if (!target) throw new Error("nothing to attach to");
const socket = new WebSocket(target);
await new Promise((open, fail) => Object.assign(socket, { onopen: open, onerror: fail }));
const waiting = new Map();
const paused = [];
const scripts = new Map();
let next = 0;
socket.onmessage = ({ data }) => {
    const said = JSON.parse(data);
    if (said.id) {
        waiting.get(said.id)?.(said.result ?? said.error);
        waiting.delete(said.id);
    } else if (said.method === "Debugger.paused") paused.shift()?.(said.params);
    else if (said.method === "Debugger.scriptParsed") scripts.set(said.params.scriptId, said.params.url);
};
socket.onclose = () => process.exit(0);
const ask = (method, params = {}) =>
    new Promise((done) => {
        waiting.set(++next, done);
        socket.send(JSON.stringify({ id: next, method, params }));
    });
await ask("HeapProfiler.startSampling", { samplingInterval: 1048576 });
await ask("Debugger.enable");
say("attached");
for (let look = 0; look < 40; look++) {
    const stop = new Promise((done) => paused.push(done));
    void ask("Debugger.pause");
    const at = await Promise.race([stop, sleep(20000)]);
    if (!at) {
        say("idle, or did not stop in time");
        paused.length = 0;
    } else {
        const place = (frame) =>
            `${frame.functionName || "(anonymous)"} ${(scripts.get(frame.location.scriptId) ?? "").split("/").slice(-3).join("/")}:${frame.location.lineNumber}:${frame.location.columnNumber}`;
        say("running", at.callFrames.slice(0, 14).map(place).join(" < "));
        for (const frame of at.callFrames.slice(0, 5)) {
            const held = [];
            for (const scope of frame.scopeChain.filter((one) => one.type !== "global").slice(0, 4)) {
                const all = await ask("Runtime.getProperties", { objectId: scope.object.objectId, ownProperties: true });
                for (const one of all.result ?? []) {
                    const text = String(one.value?.description ?? one.value?.value ?? "").slice(0, 120);
                    if (/^(Map|Set|Array)\(\d{3,}\)/.test(text) || (one.value?.type === "string" && text)) held.push(`${one.name}=${text}`);
                }
            }
            say("  in", frame.functionName || "(anonymous)", held.slice(0, 14).join(", "));
        }
        await ask("Debugger.resume");
    }
    if (look % 3 === 2) {
        const { profile } = (await ask("HeapProfiler.getSamplingProfile")) ?? {};
        const sizes = new Map();
        const walk = (node, over) => {
            const name = `${node.callFrame.functionName || "(anonymous)"}:${node.callFrame.lineNumber}:${node.callFrame.columnNumber}`;
            const mine = node.selfSize ?? 0;
            if (mine > 0) {
                const key = `${name} < ${over.slice(0, 2).join(" < ")}`;
                sizes.set(key, (sizes.get(key) ?? 0) + mine);
            }
            for (const child of node.children ?? []) walk(child, [name, ...over]);
        };
        if (profile) walk(profile.head, []);
        for (const [name, size] of [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 10))
            say("  holds", Math.round(size / 1048576), "MB", name);
    }
    await sleep(6000);
}
process.exit(0);
