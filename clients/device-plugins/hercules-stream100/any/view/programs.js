/**
 * The rules behind the view's program panel, kept apart from the drawing so
 * they can be tested: the `programs` setting read into knob lists and
 * per-category overrides and written back, which programs each zone shows,
 * and what a drop, a removal or a restore does to the rules.
 *
 * Mirrors `crates/polaris-stream100/src/audio.rs`: entries split on `;` or a
 * new line, name and programs on the first `:` or `=`; `2: Spotify` is a
 * knob's own list (the first one for a knob wins), `games+: javaw` puts a
 * program in a category and `games-: CurseForge` takes it out, an exclusion
 * winning. `compact` and `appMatches` match names the same way the device
 * does. Anything else in the line is kept as it was.
 */

"use strict";

(function () {
    const RULE_CATEGORIES = ["calls", "music", "games", "browser", "system", "other"];
    const MAX_APPS = 16;
    const MAX_LENGTH = 200;
    const VENDORS = ["microsoft", "google", "apple", "adobe", "mozilla", "steam"];

    /** A name reduced to its letters and digits, lowercased, without a folder or `.exe`. */
    function compact(name) {
        const base = String(name || "").trim().split(/[/\\]/).pop().toLowerCase();
        return (base.endsWith(".exe") ? base.slice(0, -4) : base).replace(/[^a-z0-9]/g, "");
    }

    /** Whether a program named in the rules (`app`) is the running `program`, as the device decides it. */
    function appMatches(app, program) {
        const wanted = compact(app);
        const running = compact(program);
        if (!wanted || !running) return false;
        if (wanted === running) return true;
        const [short, long] = wanted.length < running.length ? [wanted, running] : [running, wanted];
        if (short.length >= 4 && long.startsWith(short)) return true;
        const first = (String(app).split(/[^A-Za-z0-9]/).find((word) => word !== "") || "").toLowerCase();
        return first.length >= 5 && !VENDORS.includes(first) && running.startsWith(first);
    }

    /** A program name as one list item: no control characters, nor the separators that would split it. */
    function cleanName(name) {
        return String(name || "")
            .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
            .replace(/[,;]/g, " ")
            .trim()
            .slice(0, 120);
    }

    function appList(text) {
        return String(text)
            .split(/[,;\n]/)
            .map(cleanName)
            .filter((app) => app !== "")
            .slice(0, MAX_APPS);
    }

    function emptyRules() {
        const byCategory = () => Object.fromEntries(RULE_CATEGORIES.map((category) => [category, []]));
        return { knobs: [[], [], [], []], include: byCategory(), exclude: byCategory(), rest: [] };
    }

    function addUnique(list, app) {
        if (list.length < MAX_APPS && !list.some((named) => compact(named) === compact(app))) list.push(app);
    }

    /** The `programs` setting read into knob lists, overrides by category, and whatever else it held. */
    function parseRules(text) {
        const rules = emptyRules();
        const seenKnobs = new Set();
        for (const raw of String(text || "").split(/[;\n]/)) {
            const entry = raw.trim();
            if (!entry) continue;
            const at = entry.search(/[:=]/);
            if (at < 0) continue;
            const name = entry.slice(0, at).trim().toLowerCase();
            const apps = entry.slice(at + 1);
            if (/^[1-4]$/.test(name)) {
                const knob = Number(name) - 1;
                if (seenKnobs.has(knob)) continue;
                seenKnobs.add(knob);
                rules.knobs[knob] = appList(apps);
                continue;
            }
            const sign = name.slice(-1);
            const category = name.slice(0, -1).trim();
            if ((sign === "+" || sign === "-") && RULE_CATEGORIES.includes(category)) {
                const list = (sign === "+" ? rules.include : rules.exclude)[category];
                for (const app of appList(apps)) addUnique(list, app);
                continue;
            }
            rules.rest.push(entry);
        }
        return rules;
    }

    /** The rules written back as one line, knobs first, then the overrides, then what was kept. */
    function serializeRules(rules) {
        const entries = [];
        rules.knobs.forEach((apps, index) => {
            if (apps.length) entries.push(`${index + 1}: ${apps.join(", ")}`);
        });
        for (const category of RULE_CATEGORIES) {
            if (rules.include[category].length) entries.push(`${category}+: ${rules.include[category].join(", ")}`);
            if (rules.exclude[category].length) entries.push(`${category}-: ${rules.exclude[category].join(", ")}`);
        }
        return [...entries, ...rules.rest].join("; ");
    }

    function copyRules(rules) {
        const copyLists = (lists) => Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, [...list]]));
        return { knobs: rules.knobs.map((apps) => [...apps]), include: copyLists(rules.include), exclude: copyLists(rules.exclude), rest: [...rules.rest] };
    }

    function excludedFrom(rules, category, name) {
        return rules.exclude[category].some((app) => appMatches(app, name));
    }

    /**
     * The category a running program counts in under these rules. `reported` is
     * the one the app gave it, with the rules it had then; a program put in a
     * category by hand goes there, one taken out of its own falls to Other, and
     * one taken out of Other as well counts nowhere (null).
     */
    function effectiveCategory(rules, program) {
        for (const category of RULE_CATEGORIES) {
            if (rules.include[category].some((app) => appMatches(app, program.name)) && !excludedFrom(rules, category, program.name)) return category;
        }
        const reported = RULE_CATEGORIES.includes(program.category) ? program.category : null;
        if (reported === null || !excludedFrom(rules, reported, program.name)) return reported;
        return excludedFrom(rules, "other", program.name) ? null : "other";
    }

    /**
     * What a category's zone shows: the programs put there by hand (`added`),
     * the running ones that count there by the device's own rules
     * (`automatic`), and the ones taken out (`excluded`), each with whether a
     * running program by that name is playing sound.
     */
    function zoneMembers(rules, running, category) {
        const programs = Array.isArray(running) ? running : [];
        const playing = (name) => programs.some((program) => program.playing && appMatches(name, program.name));
        const isRunning = (name) => programs.some((program) => appMatches(name, program.name));
        const members = rules.include[category].map((name) => ({ name, kind: "added", playing: playing(name), running: isRunning(name) }));
        for (const program of programs) {
            if (effectiveCategory(rules, program) !== category) continue;
            if (rules.include[category].some((app) => appMatches(app, program.name))) continue;
            if (members.some((member) => compact(member.name) === compact(program.name))) continue;
            members.push({ name: program.name, kind: "automatic", playing: program.playing === true, running: true });
        }
        for (const name of rules.exclude[category]) members.push({ name, kind: "excluded", playing: playing(name), running: isRunning(name) });
        return members;
    }

    /** A knob's own programs, for a knob set to the programs it is given. */
    function knobMembers(rules, running, knob) {
        const programs = Array.isArray(running) ? running : [];
        return rules.knobs[knob].map((name) => ({
            name,
            kind: "added",
            playing: programs.some((program) => program.playing && appMatches(name, program.name)),
            running: programs.some((program) => appMatches(name, program.name))
        }));
    }

    /** A program dropped on a category: it counts there, put there by hand unless the device already does so. */
    function dropOnCategory(rules, program, category) {
        const next = copyRules(rules);
        const name = cleanName(program.name);
        if (!name || !RULE_CATEGORIES.includes(category)) return next;
        next.exclude[category] = next.exclude[category].filter((app) => !appMatches(app, name));
        for (const other of RULE_CATEGORIES) {
            if (other !== category) next.include[other] = next.include[other].filter((app) => !appMatches(app, name));
        }
        const already = next.include[category].some((app) => appMatches(app, name));
        if (!already && effectiveCategory(next, { name, category: program.category }) !== category) next.include[category].push(name);
        return next;
    }

    /** A program taken out of a category: one put there by hand is no longer, one there by the rules is excluded. */
    function removeFromCategory(rules, member, category) {
        const next = copyRules(rules);
        if (!RULE_CATEGORIES.includes(category)) return next;
        if (member.kind === "added") {
            next.include[category] = next.include[category].filter((app) => compact(app) !== compact(member.name));
            return next;
        }
        const name = cleanName(member.name);
        if (name && !excludedFrom(next, category, name)) next.exclude[category].push(name);
        return next;
    }

    /** An excluded program put back: its exclusion is dropped. */
    function restoreToCategory(rules, name, category) {
        const next = copyRules(rules);
        if (RULE_CATEGORIES.includes(category)) next.exclude[category] = next.exclude[category].filter((app) => compact(app) !== compact(name));
        return next;
    }

    function dropOnKnob(rules, program, knob) {
        const next = copyRules(rules);
        const name = cleanName(program.name);
        if (name && next.knobs[knob] && !next.knobs[knob].some((app) => compact(app) === compact(name))) next.knobs[knob].push(name);
        return next;
    }

    function removeFromKnob(rules, name, knob) {
        const next = copyRules(rules);
        if (next.knobs[knob]) next.knobs[knob] = next.knobs[knob].filter((app) => compact(app) !== compact(name));
        return next;
    }

    /** Whether the rules fit the setting: at most 16 programs in a list and 200 characters in all. */
    function fits(rules) {
        const lists = [...rules.knobs, ...Object.values(rules.include), ...Object.values(rules.exclude)];
        return lists.every((list) => list.length <= MAX_APPS) && serializeRules(rules).length <= MAX_LENGTH;
    }

    /** The letter shown on a program's badge. */
    function initial(name) {
        const letter = String(name || "").match(/[\p{L}\p{N}]/u);
        return letter ? letter[0].toUpperCase() : "?";
    }

    /** The running programs as the app answered them: named, deduplicated, at most 400. */
    function readPrograms(value) {
        if (!Array.isArray(value)) return null;
        const seen = new Set();
        const out = [];
        for (const item of value.slice(0, 400)) {
            if (!item || typeof item !== "object" || typeof item.name !== "string") continue;
            const name = cleanName(item.name);
            const key = compact(name) || name.toLowerCase();
            if (!name || seen.has(key)) continue;
            seen.add(key);
            out.push({ name, playing: item.playing === true, category: RULE_CATEGORIES.includes(item.category) ? item.category : null });
        }
        return out.sort((a, b) => Number(b.playing) - Number(a.playing) || a.name.localeCompare(b.name));
    }

    const api = {
        RULE_CATEGORIES,
        MAX_LENGTH,
        compact,
        appMatches,
        parseRules,
        serializeRules,
        effectiveCategory,
        zoneMembers,
        knobMembers,
        dropOnCategory,
        removeFromCategory,
        restoreToCategory,
        dropOnKnob,
        removeFromKnob,
        fits,
        initial,
        readPrograms
    };
    if (typeof module !== "undefined") module.exports = api;
    else globalThis.StreamPrograms = api;
})();
