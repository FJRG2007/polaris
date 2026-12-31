/**
 * The page an animation or clip block is played in. It is what an agent wrote,
 * so it runs in a sandboxed frame with no origin and no network
 * (`STAGE_CSP`), and speaks to the board only by messages.
 *
 * The `whiteboard` names it offers follow Whiteboard's (MIT, see
 * THIRD_PARTY_NOTICES.md); the runtime behind them is Polaris's own, on the
 * browser's Web Animations.
 */

import type { BlockOf } from "./blocks";

export const STAGE_CSP = [
    "sandbox allow-scripts",
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'"
].join("; ");

const KIT = `
:root { color-scheme: light dark; --wb-duration: 450ms; }
html, body { margin: 0; background: transparent; color: var(--wb-ink); font: 14px/1.5 system-ui, sans-serif; }
body { padding: 8px; overflow-x: auto; }
[data-wb-open] { cursor: pointer; }
[data-wb-open]:hover, [data-wb-open]:focus-visible { outline: 1.5px solid var(--wb-accent); outline-offset: 2px; }
[hidden] { display: none !important; }
`;

const RUNTIME = `
(() => {
    const config = window.__stage;
    const handlers = new Map();
    const say = (message) => parent.postMessage({ source: "wb-stage", ...message }, "*");
    const all = (selector) => typeof selector === "string" ? [...document.querySelectorAll(selector)] : [selector].flat();
    const timelines = new Map();
    let scenario = config.scenarios[0] ?? "";

    function timeline() {
        const steps = [];
        const markers = new Map();
        let end = 0;
        const at = (position) => typeof position === "number" ? position : position && markers.has(position) ? markers.get(position) : end;
        const api = {
            add(target, props, options = {}, position) {
                const start = at(position ?? options.at);
                const duration = options.duration ?? 450;
                steps.push({ start, duration, targets: all(target), props, easing: options.ease ?? "ease" });
                end = Math.max(end, start + duration + (options.delay ?? 0));
                return api;
            },
            set(target, values, position) {
                steps.push({ start: at(position), duration: 0, targets: all(target), props: values });
                return api;
            },
            call(run, position) {
                steps.push({ start: at(position), duration: 0, targets: [], run });
                return api;
            },
            marker(key, position) {
                markers.set(key, at(position));
                return api;
            },
            steps,
            markers,
            get duration() { return end; }
        };
        return api;
    }

    // Draw a clip as it stands at time: every step before it applied in order,
    // from the page as it was, so a jump back undoes what came after.
    const original = new Map();
    let animations = [];
    function seek(line, time, animate) {
        animations.forEach((animation) => animation.cancel());
        animations = [];
        original.forEach((values, element) => {
            element.textContent = values.text ?? element.textContent;
            element.className = values.className;
        });
        const ordered = [...line.steps].sort((a, b) => a.start - b.start);
        for (const step of ordered) {
            if (step.run) { if (step.start <= time) step.run(); continue; }
            for (const element of step.targets) {
                if (step.duration === 0) {
                    if (step.start > time) continue;
                    if (!original.has(element))
                        original.set(element, { className: element.className, text: "textContent" in step.props ? element.textContent : null });
                    for (const [name, value] of Object.entries(step.props)) {
                        if (name === "textContent") element.textContent = String(value);
                        else if (name === "className") element.className = String(value);
                        else element.style.setProperty(name, String(value));
                    }
                } else {
                    const animation = element.animate(step.props, { duration: step.duration, delay: step.start, easing: step.easing, fill: "both" });
                    animation.currentTime = time;
                    if (animate) animation.play(); else animation.pause();
                    animations.push(animation);
                }
            }
        }
    }

    window.whiteboard = {
        frames: config.frames,
        markers: config.markers,
        frame: null,
        marker: null,
        timeline,
        clip(key = "") {
            const line = timeline();
            timelines.set(key, line);
            return line;
        },
        on(key, run) {
            handlers.set(key, [...(handlers.get(key) ?? []), run]);
        }
    };

    function go(key, nextScenario, animate) {
        scenario = nextScenario ?? scenario;
        const frame = config.frames.find((item) => item.key === key);
        const marker = config.markers.find((item) => item.key === key);
        window.whiteboard.frame = frame ?? null;
        window.whiteboard.marker = marker ?? null;
        document.documentElement.dataset.frame = key;
        document.querySelectorAll("[data-wb-frames]").forEach((element) => {
            element.hidden = !element.dataset.wbFrames.split(/\\s+/).includes(key);
        });
        const line = timelines.get(scenario) ?? timelines.get("");
        if (marker && line) seek(line, line.markers.get(key) ?? 0, animate);
        (handlers.get(key) ?? []).forEach((run) => run(frame ?? marker));
        size();
    }

    let last = 0;
    function size() {
        const height = Math.ceil(document.body.getBoundingClientRect().height);
        if (height !== last) say({ type: "height", height: (last = height) });
    }

    addEventListener("message", (event) => {
        if (event.source !== parent || !event.data || event.data.source !== "wb-board") return;
        const data = event.data;
        if (data.type === "go") go(data.key, data.scenario, data.animate);
        if (data.type === "theme")
            for (const [name, value] of Object.entries(data.variables))
                document.documentElement.style.setProperty("--wb-" + name, value);
    });
    document.addEventListener("click", (event) => {
        const target = event.target.closest?.("[data-wb-open]");
        if (target) say({ type: "open", name: target.dataset.wbOpen });
    });
    addEventListener("error", (event) => say({ type: "error", message: String(event.message).slice(0, 300) }));
    addEventListener("load", () => { new ResizeObserver(size).observe(document.body); say({ type: "ready" }); });
})();
`;

/** JSON that cannot close the script element it sits in. */
const inline = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

export function stageDocument(block: BlockOf<"animation"> | BlockOf<"clip">): string {
    const config = {
        frames: block.type === "animation" ? block.frames : [],
        markers: block.type === "clip" ? block.markers : [],
        scenarios: block.scenarios?.map((scenario) => scenario.key) ?? []
    };
    // The runtime is first, so the author's scripts find `whiteboard` defined.
    return `<!doctype html><html><head><meta charset="utf-8"><style>${KIT}</style><script>window.__stage=${inline(config)};${RUNTIME}</script></head><body>${block.html}</body></html>`;
}
