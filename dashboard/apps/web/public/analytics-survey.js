/*
 * Polaris surveys: a few questions in a corner of the page.
 *
 * Loaded by analytics.js only on a site with a survey running. What to ask and
 * when comes from Polaris; the answers go back as each question is answered, so
 * somebody who leaves halfway still said something. It draws inside a shadow
 * root, so the page's styles and this one never touch, and sets its own through
 * a constructed sheet, which a strict content policy allows.
 *
 * Nobody is asked twice: closing or finishing one is remembered in the browser
 * under `polaris.survey.<id>`, which says nothing about who they are.
 *
 * Plain ASCII, with everything else escaped: a page that declares no encoding
 * would draw the stars as noise.
 *
 * The dashboard draws the same window for its preview: PolarisSurvey.draw().
 */
(() => {
    "use strict";

    const WORDS = {
        en: { next: "Next", send: "Send", close: "Close", back: "Back", thanks: "Thank you", low: "Not likely", high: "Very likely", write: "Your answer", star: "{n} out of 5" },
        es: { next: "Siguiente", send: "Enviar", close: "Cerrar", back: "Atr\u00e1s", thanks: "Gracias", low: "Nada probable", high: "Muy probable", write: "Tu respuesta", star: "{n} de 5" }
    };

    const CSS = `
:host { all: initial; position: fixed; z-index: 2147483000; bottom: 16px; inset-inline-end: 16px; }
:host([data-side="start"]) { inset-inline-end: auto; inset-inline-start: 16px; }
:host([data-inline]) { position: static; display: block; }
* { box-sizing: border-box; font-family: inherit; }
.box { --bg: #ffffff; --ink: #16181d; --soft: #5b616e; --line: #d5d8df; --hover: #f1f2f5; --accent: #5b2ee5; --on: #ffffff;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--ink); background: var(--bg);
  width: min(340px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow-y: auto; overscroll-behavior: contain;
  border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 12px 32px rgb(0 0 0 / 0.18); padding: 16px; }
:host([data-inline]) .box { width: 100%; box-shadow: none; }
@media (prefers-color-scheme: dark) { .box { --bg: #17181c; --ink: #f2f3f5; --soft: #a5abb8; --line: #383b44; --hover: #24262d; --accent: #8a6bff; --on: #101114; } }
.top { display: flex; align-items: flex-start; gap: 8px; }
.ask { flex: 1; min-width: 0; margin: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.x { flex: none; width: 28px; height: 28px; margin: -4px -6px 0 0; border: 0; border-radius: 6px; background: none; color: var(--soft); font-size: 18px; line-height: 1; cursor: pointer; }
.x:hover, .pick:hover, .back:hover { background: var(--hover); }
.body { margin-top: 12px; display: flex; flex-direction: column; gap: 6px; }
.row { display: flex; gap: 4px; }
.scale { display: grid; grid-template-columns: repeat(11, minmax(0, 1fr)); gap: 3px; }
.pick { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px;
  background: none; color: inherit; font-size: 14px; text-align: start; cursor: pointer; overflow-wrap: anywhere; }
.row .pick, .scale .pick { justify-content: center; padding: 6px 0; }
.row .pick { font-size: 20px; color: var(--soft); }
.pick[aria-checked="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.row .pick[data-on] { color: var(--accent); }
.ends { display: flex; justify-content: space-between; gap: 12px; color: var(--soft); font-size: 12px; }
textarea { width: 100%; min-height: 80px; resize: vertical; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: none; color: inherit; font-size: 14px; }
.foot { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
.step { flex: 1; color: var(--soft); font-size: 12px; }
.go, .back { min-height: 34px; padding: 0 14px; border: 0; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; }
.go { background: var(--accent); color: var(--on); }
.go[disabled] { opacity: 0.5; cursor: default; }
.back { background: none; color: var(--soft); }
button:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.done { margin: 0; padding: 4px 0; text-align: center; font-weight: 600; overflow-wrap: anywhere; }
`;

    const make = (tag, props, ...children) => {
        const node = document.createElement(tag);
        for (const [name, value] of Object.entries(props || {})) {
            if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
            else if (value === true) node.setAttribute(name, "");
            else if (value !== false && value != null) node.setAttribute(name, String(value));
        }
        node.append(...children.filter((child) => child != null));
        return node;
    };

    function words(language) {
        const asked = language || document.documentElement.lang || navigator.language || "en";
        return WORDS[asked.toLowerCase().split("-")[0]] || WORDS.en;
    }

    /**
     * Draw a survey in `host`. `on.answer(answers, done)` after each question,
     * `on.close(finished)` once it is put away.
     */
    function draw(host, definition, on, language) {
        const say = words(language);
        const root = host.shadowRoot || host.attachShadow({ mode: "open" });
        try {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(CSS);
            root.adoptedStyleSheets = [sheet];
        } catch {
            const style = document.createElement("style");
            style.textContent = CSS;
            root.append(style);
        }
        if (definition.side === "start") host.setAttribute("data-side", "start");
        const answers = {};
        let at = 0;
        let finished = false;
        const box = make("div", { class: "box", role: "dialog", "aria-labelledby": "ask" });
        root.querySelector(".box")?.remove();
        root.append(box);

        const close = () => on.close(finished);
        box.addEventListener("keydown", (event) => {
            if (event.key === "Escape") close();
        });
        const closer = () => make("button", { class: "x", type: "button", "aria-label": say.close, title: say.close, onclick: close }, "\u00d7");

        function thanks() {
            finished = true;
            const text = make("p", { class: "ask", id: "ask", role: "status" }, definition.thanks || say.thanks);
            box.replaceChildren(make("div", { class: "top" }, text, closer()));
        }

        function step(focus) {
            const question = definition.questions[at];
            const last = at === definition.questions.length - 1;
            const go = make("button", { class: "go", type: "button", onclick: next }, last ? say.send : say.next);
            const given = () => {
                const value = answers[question.id];
                return Array.isArray(value) || typeof value === "string" ? value.length > 0 : value !== undefined;
            };
            const refresh = () => {
                go.disabled = question.required && !given();
            };

            function next() {
                if (go.disabled) return;
                on.answer({ ...answers }, last);
                if (last) return thanks();
                at += 1;
                step(true);
            }

            /** One of a set: arrows move between them, as in any radio group. */
            function radios(values, wrap, label, name) {
                const group = make("div", { class: wrap, role: "radiogroup", "aria-labelledby": "ask" });
                const paint = () => {
                    const chosen = values.indexOf(answers[question.id]);
                    [...group.children].forEach((button, index) => {
                        button.setAttribute("aria-checked", String(index === chosen));
                        button.tabIndex = index === (chosen === -1 ? 0 : chosen) ? 0 : -1;
                        if (question.kind === "rating") button.toggleAttribute("data-on", index <= chosen);
                    });
                    refresh();
                };
                values.forEach((value, index) => {
                    group.append(
                        make(
                            "button",
                            {
                                class: "pick",
                                type: "button",
                                role: "radio",
                                "aria-label": name ? name(value) : null,
                                onclick: () => {
                                    answers[question.id] = value;
                                    paint();
                                },
                                onkeydown: (event) => {
                                    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
                                    if (!move) return;
                                    event.preventDefault();
                                    const to = (index + move + values.length) % values.length;
                                    answers[question.id] = values[to];
                                    paint();
                                    group.children[to].focus();
                                }
                            },
                            label(value)
                        )
                    );
                });
                paint();
                return group;
            }

            const body = make("div", { class: "body" });
            if (question.kind === "rating") {
                body.append(radios([1, 2, 3, 4, 5], "row", () => "\u2605", (n) => say.star.replace("{n}", n)));
            } else if (question.kind === "recommend") {
                body.append(
                    radios([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "scale", String),
                    make("div", { class: "ends", "aria-hidden": "true" }, make("span", null, say.low), make("span", null, say.high))
                );
            } else if (question.kind === "choice") {
                body.append(radios(question.options, "body", String));
            } else if (question.kind === "choices") {
                const chosen = new Set(answers[question.id] || []);
                for (const option of question.options) {
                    const button = make("button", { class: "pick", type: "button", role: "checkbox", "aria-checked": chosen.has(option) }, option);
                    button.addEventListener("click", () => {
                        if (!chosen.delete(option)) chosen.add(option);
                        button.setAttribute("aria-checked", String(chosen.has(option)));
                        answers[question.id] = [...chosen];
                        refresh();
                    });
                    body.append(button);
                }
            } else {
                const field = make("textarea", { maxlength: 2000, "aria-labelledby": "ask", placeholder: say.write });
                field.value = answers[question.id] || "";
                field.addEventListener("input", () => {
                    answers[question.id] = field.value.trim();
                    refresh();
                });
                body.append(field);
            }
            refresh();
            const many = definition.questions.length > 1;
            box.replaceChildren(
                make("div", { class: "top" }, make("p", { class: "ask", id: "ask" }, question.text), closer()),
                body,
                make(
                    "div",
                    { class: "foot" },
                    make("span", { class: "step" }, many ? `${at + 1}/${definition.questions.length}` : ""),
                    at > 0 ? make("button", { class: "back", type: "button", onclick: () => ((at -= 1), step(true)) }, say.back) : null,
                    go
                )
            );
            // Only once they are in it: a window that takes the keyboard uninvited
            // interrupts whoever was typing.
            if (focus) box.querySelector('[role="radio"][tabindex="0"], [role="checkbox"], textarea')?.focus();
        }
        step(false);
    }

    window.PolarisSurvey = { draw };

    const context = window.polarisRecorder;
    const running = context && context.options && context.options["data-surveys"];
    if (!Array.isArray(running) || running.length === 0 || context.surveysStarted) return;
    context.surveysStarted = true;

    const memory = (id) => `polaris.survey.${id}`;
    const asked = (id) => {
        try {
            return localStorage.getItem(memory(id)) !== null;
        } catch {
            return false;
        }
    };
    const remember = (id) => {
        try {
            localStorage.setItem(memory(id), "1");
        } catch {
            /* storage refused: it can only be asked again */
        }
    };
    const onPage = (paths) =>
        paths.length === 0 ||
        paths.some((path) => (path.endsWith("*") ? location.pathname.startsWith(path.slice(0, -1)) : location.pathname === path));
    const privateNow = () => {
        const path = location.pathname.toLowerCase();
        return (context.privatePaths || []).some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    };

    function send(body) {
        fetch(`${context.host}/api/analytics/survey`, {
            method: "POST",
            body: JSON.stringify({ ...body, key: context.key }),
            headers: { "Content-Type": "application/json" },
            keepalive: true,
            mode: "cors",
            credentials: "omit"
        }).catch(() => {});
    }

    const newId = () => {
        if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
        // A page without https has no randomUUID, and still has the numbers for one.
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    };

    /** One at a time, however many are due. */
    let open = false;

    function show(survey) {
        if (open || asked(survey.id) || context.silenced() || privateNow() || !onPage(survey.definition.paths)) return false;
        open = true;
        const host = document.createElement("div");
        const id = newId();
        let answered = false;
        document.body.append(host);
        draw(host, survey.definition, {
            answer(answers, done) {
                answered = true;
                remember(survey.id);
                send({ type: "answer", survey: survey.id, id, url: location.pathname, answers, done });
                if (done && window.polaris) window.polaris.event("survey", { survey: survey.name });
            },
            close() {
                if (!answered) send({ type: "closed", survey: survey.id });
                remember(survey.id);
                host.remove();
                open = false;
            }
        });
        send({ type: "shown", survey: survey.id });
        return true;
    }

    for (const survey of running) {
        const { when, sample } = survey.definition;
        if (asked(survey.id) || Math.random() * 100 >= sample) continue;
        if (when.type === "event") {
            // Sent by the page through analytics.js, which says so on the document.
            document.addEventListener("polaris:event", (sent) => {
                if (sent.detail === when.value) show(survey);
            });
            continue;
        }
        let due = false;
        const check = () => {
            if (when.type === "scroll") {
                const room = document.documentElement.scrollHeight - innerHeight;
                if (room > 0 && (scrollY / room) * 100 >= when.value) due = true;
            }
            // A page it is not for, or another one open: looked at again while they browse.
            if (due && show(survey)) clearInterval(timer);
        };
        const timer = setInterval(check, 1000);
        if (when.type === "seconds")
            setTimeout(() => {
                due = true;
                check();
            }, when.value * 1000);
    }
})();
