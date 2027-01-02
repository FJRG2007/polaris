// @vitest-environment jsdom
// The shooter engine on its own, booted through the flat test arena, and the controls driven by real key events.
import { join } from "node:path";
import { URL as FileUrl, fileURLToPath } from "node:url";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startArena } from "../../../arcade/game/test-arena/main.js";
import { GameMenu } from "../../../arcade/engine/shooter/ui/game-menu.js";
import { CameraSystem } from "../../../arcade/engine/shooter/camera/cameras.js";
import { bindings } from "../../../arcade/engine/shooter/input/keybindings.js";

const APP = fileURLToPath(new FileUrl("../../../arcade/", import.meta.url));

// jsdom draws nothing: the muzzle flash's texture only needs a context that accepts the calls
HTMLCanvasElement.prototype.getContext = (() => ({
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    set fillStyle(_value: unknown) {}
})) as never;

function key(type: "keydown" | "keyup", code: string, target: EventTarget = window) {
    target.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

function arena() {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    return { game: startArena({ canvas }), canvas };
}

afterEach(() => {
    bindings.reset();
    localStorage.clear();
    document.body.innerHTML = "";
    document.body.className = "";
});

describe("the engine", () => {
    it("names no game and no city", () => {
        const folder = join(APP, "engine", "shooter");
        const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".js"));
        expect(files.length).toBeGreaterThan(20);
        for (const file of files) {
            const code = readFileSync(join(folder, file), "utf8").replace(/.*\bMIT\b.*/g, "");
            expect(code, file).not.toMatch(/new[ -]?york|\bnyc\b|manhattan|from '[^']*\/game\/(?!shared\/)/i);
        }
    });

    it("boots a second game on foot with its own arsenal, and runs it", () => {
        const { game } = arena();
        for (let frame = 0; frame < 30; frame++) game.update(1 / 60, frame / 60);
        expect(game.snapshot()).toMatchObject({ mode: "person", weapon: "blaster", health: 100, x: 0, z: 10 });
        expect(Object.keys(game.controller.entities)).toEqual(["person"]);
        expect(localStorage.getItem("arena-controls")).toBeNull();
        // The theme's own HUD color and skin, over the engine's
        expect(document.querySelector<HTMLElement>("[data-x=\"health\"]")!.style.background).toMatch(/245, 158, 11|f59e0b/);
        expect(game.controller.character).toMatchObject({ girth: 1.1, seed: 4.2 });
    });

    it("walks where the keys say", () => {
        const { game } = arena();
        key("keydown", "KeyW");
        for (let frame = 0; frame < 30; frame++) game.update(1 / 60, frame / 60);
        key("keyup", "KeyW");
        const body = game.controller.getActiveEntity();
        expect(Math.hypot(body.position.x, body.position.z - 10)).toBeGreaterThan(1);
    });
});

describe("toggle or hold, by key events", () => {
    it("switches the crouch, or holds it", () => {
        const { game } = arena();
        const person = game.controller.entities.person;
        key("keydown", "KeyC");
        key("keyup", "KeyC");
        expect(person.crouching).toBe(true);
        key("keydown", "KeyC");
        key("keyup", "KeyC");
        expect(person.crouching).toBe(false);
        bindings.setMode("crouch", "hold");
        key("keydown", "KeyC");
        expect(person.crouching).toBe(true);
        key("keyup", "KeyC");
        expect(person.crouching).toBe(false);
    });

    it("keeps a crouch while Shift stays held, through a change of direction, and stands on a fresh press", () => {
        const { game } = arena();
        const person = game.controller.entities.person;
        const step = () => game.update(1 / 60, 0);
        key("keydown", "ShiftLeft");
        key("keydown", "KeyC");
        step();
        for (const code of ["KeyW", "KeyD"]) {
            key("keydown", code);
            step();
            key("keyup", code);
            step();
            expect(person.crouching).toBe(true);
        }
        key("keyup", "ShiftLeft");
        step();
        key("keydown", "KeyW");
        key("keydown", "ShiftLeft");
        step();
        expect(person.crouching).toBe(false);
    });

    it("says a reload where it can be seen", () => {
        const { game } = arena();
        const label = () => document.querySelector(".shooter-reload")!.textContent;
        game.update(1 / 60, 0);
        expect(label()).toBe("");
        const { shooter } = game;
        shooter.inventory[shooter.current].reloadingUntil = shooter.time + 5;
        game.update(1 / 60, 0);
        expect(label()).not.toBe("");
    });

    it("holds the sprint, or switches it", () => {
        const { game } = arena();
        key("keydown", "ShiftLeft");
        key("keyup", "ShiftLeft");
        expect(game.controller.keys.turbo).toBe(false);
        bindings.setMode("sprint", "toggle");
        key("keydown", "ShiftLeft");
        key("keyup", "ShiftLeft");
        expect(game.controller.keys.turbo).toBe(true);
    });

    it("moves an action to the key it was bound to", () => {
        const { game } = arena();
        bindings.bind("forward", "KeyT");
        key("keydown", "KeyW");
        expect(game.controller.keys.forward).toBe(false);
        key("keydown", "KeyT");
        expect(game.controller.keys.forward).toBe(true);
        key("keyup", "KeyT");
        expect(game.controller.keys.forward).toBe(false);
    });
});

describe("the menu and the cursor", () => {
    function menu() {
        const page = readFileSync(join(APP, "game", "new-york", "index.html"), "utf8");
        document.body.innerHTML = page.slice(page.indexOf("<body"), page.lastIndexOf("</body>")).replace(/^<body[^>]*>/, "");
        document.body.appendChild(document.createElement("canvas"));
        HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        HTMLDialogElement.prototype.close = function () { this.open = false; };
        const canvas = [...document.querySelectorAll("canvas")].at(-1)!;
        let locked = false;
        Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => (locked ? canvas : null) });
        document.exitPointerLock = () => {
            locked = false;
        };
        canvas.requestPointerLock = vi.fn(async () => {
            locked = true;
        });
        window.matchMedia = vi.fn(() => ({ matches: true })) as never;
        const cameras = new CameraSystem(canvas, { getActiveEntity: () => ({ type: "person", heading: 0 }) });
        let paused = false;
        cameras.lockAllowed = () => !paused;
        const gameMenu = new GameMenu({
            audio: { enabled: true, volume: 1, supported: true, setEnabled() {}, setVolume() {} },
            mode: () => "person", controls: () => [], quality: () => "", blocked: () => false,
            freeMouse: () => cameras.freeMouse(),
            onOpenChange: (open: boolean) => {
                paused = open;
                if (open) cameras.releaseLock();
                else cameras.requestLock();
                cameras.syncCursor();
            }
        });
        const hidden = () => document.body.classList.contains("cursor-hidden");
        const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
        return { cameras, canvas, gameMenu, hidden, click };
    }

    it("shows the cursor over the menu and takes the mouse back on resume", () => {
        const { canvas, gameMenu, hidden, click } = menu();
        key("keydown", "KeyP", document.body);
        expect(gameMenu.isOpen).toBe(true);
        expect(hidden()).toBe(false);
        click("[data-menu-action=\"resume\"]");
        expect(gameMenu.isOpen).toBe(false);
        expect(canvas.requestPointerLock).toHaveBeenCalled();
        expect(hidden()).toBe(true);
    });

    it("frees the mouse for the toolbar until the game is clicked again", () => {
        const { cameras, gameMenu, hidden, click } = menu();
        gameMenu.open();
        click("[data-menu-action=\"toolbar\"]");
        expect(gameMenu.isOpen).toBe(false);
        expect(hidden()).toBe(false);
        cameras.requestLock();
        cameras.syncCursor();
        expect(hidden()).toBe(true);
    });

    it("rebinds a key from the controls page", () => {
        const { gameMenu, click } = menu();
        gameMenu.open();
        click("[data-menu-open=\"controls\"]");
        click("#menu-bindings [data-action=\"reload\"]");
        key("keydown", "KeyT");
        expect(bindings.keys.reload).toBe("KeyT");
        click("#menu-bindings [data-mode=\"aim\"]");
        expect(bindings.modes.aim).toBe("toggle");
    });

    it("hides the cursor over the game only, so the toolbar is never without one", () => {
        const css = readFileSync(join(APP, "game", "new-york", "style.css"), "utf8");
        expect(css).toMatch(/body\.cursor-hidden canvas \{\s*cursor: none/);
        expect(css).not.toMatch(/body\.cursor-hidden \*/);
    });
});
