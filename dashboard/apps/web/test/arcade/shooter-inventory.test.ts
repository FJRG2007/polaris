// @vitest-environment jsdom
// What is carried: one pool of rounds per type, things taken with the key and never by walking over them, dropping
// and splitting, and the numbers a found weapon is compared by.
import { afterEach, describe, expect, it } from "vitest";
import { startArena } from "../../../arcade/game/test-arena/main.js";
import { NEW_YORK_THEME } from "../../../arcade/game/new-york/engine/theme.js";
import { InventoryScreen } from "../../../arcade/engine/shooter/ui/inventory-screen.js";
import { bindings, canonical } from "../../../arcade/engine/shooter/input/keybindings.js";
import { MOST_CELLS, addCell, carriedWeapon, compareStats, moveSlot, takeRounds, weaponStats } from "../../../arcade/engine/shooter/combat/inventory.js";

HTMLCanvasElement.prototype.getContext = (() => ({
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    set fillStyle(_value: unknown) {}
})) as never;

afterEach(() => {
    bindings.reset();
    localStorage.clear();
    document.body.innerHTML = "";
    document.body.className = "";
});

describe("the rounds and the slots", () => {
    const { pistol, smg } = NEW_YORK_THEME.weapons;

    it("draws every weapon of a type from one pool, and brings none with a dropped gun", () => {
        const pool: Record<string, number> = {};
        const first = carriedWeapon(pistol, pool);
        const second = carriedWeapon(smg, pool);
        expect(first.reserve).toBe(pistol.reserve + smg.reserve);
        second.reserve -= 10;
        expect(first.reserve).toBe(pistol.reserve + smg.reserve - 10);
        carriedWeapon(smg, pool, { magazine: 3, fresh: false });
        expect(first.reserve).toBe(pistol.reserve + smg.reserve - 10);
    });

    it("never takes out more than there is", () => {
        const pool = { light: 7 };
        expect(takeRounds(pool, "light", 20)).toBe(7);
        expect(takeRounds(pool, "light", 1)).toBe(0);
    });

    it("moves a slot, and stops at the ends", () => {
        expect(moveSlot(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
        expect(moveSlot(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    });

    it("holds a few shield cells and no more", () => {
        const cells = {};
        for (let i = 0; i < MOST_CELLS; i++) expect(addCell(cells, 50)).toBe(true);
        expect(addCell(cells, 100)).toBe(false);
    });

    it("counts a shorter reload as better", () => {
        const better = compareStats(weaponStats(pistol), weaponStats(smg));
        expect(better).toMatchObject({ damage: 1, rate: -1, magazine: -1, reload: 1 });
    });

    it("opens on Tab or I, and keeps a menu key saved as Tab from taking it", () => {
        expect(canonical("KeyI")).toBe("Tab");
        localStorage.setItem("arena-controls", JSON.stringify({ keys: { menu: "Tab" }, modes: {} }));
        bindings.load();
        expect(bindings.keys.inventory).toBe("Tab");
        expect(bindings.keys.menu).not.toBe("Tab");
    });
});

describe("things on the ground", () => {
    function setup() {
        const canvas = document.createElement("canvas");
        document.body.appendChild(canvas);
        const game = startArena({ canvas });
        game.update(1 / 60, 0);
        const { shooter, controller } = game;
        shooter.clearPickups();
        const at = controller.entities.person.position;
        return { game, shooter, at };
    }

    it("are taken with the key, never by walking over them", () => {
        const { game, shooter, at } = setup();
        shooter.dropItem(at.x, at.z, { kind: "shield", amount: 50 }, at.y);
        for (let i = 0; i < 10; i++) game.update(1 / 60, 0);
        expect(shooter.pickups).toHaveLength(1);
        const found = shooter.lootAt();
        expect(found).toMatchObject({ type: "item" });
        shooter.pickUp(found.pickup);
        expect(shooter.pickups).toHaveLength(0);
        expect(shooter.cells).toEqual({ 50: 1 });
    });

    it("are dropped and split from the inventory, and the last weapon stays", () => {
        const { shooter } = setup();
        const held = shooter.current;
        shooter.dropWeapon(held);
        expect(shooter.inventory[held]).toBeDefined();
        const type = Object.keys(shooter.ammo)[0]!;
        const before = shooter.ammo[type];
        shooter.dropAmmo(type, Math.ceil(before / 2));
        expect(shooter.ammo[type]).toBe(before - Math.ceil(before / 2));
        expect(shooter.pickups.at(-1)).toMatchObject({ kind: "ammo", rounds: Math.ceil(before / 2) });
    });

    it("leaves the screen's actions to the shooter", () => {
        HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        HTMLDialogElement.prototype.close = function () { this.open = false; };
        const { shooter } = setup();
        const changes: boolean[] = [];
        const screen = new InventoryScreen({ shooter, onOpenChange: (open: boolean) => changes.push(open) });
        screen.open();
        expect(screen.dialog.querySelectorAll("[data-slot]")).toHaveLength(shooter.slots.length);
        screen.close();
        expect(changes).toEqual([true, false]);
    });
});
