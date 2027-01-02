// Skyline Roam's look and arsenal, as the engine's shooter takes them.
import { defineTheme, defineWeapons } from '../../../engine/shooter/combat/define-weapons.js';

const WEAPONS = defineWeapons({
  pistol: {
    id: 'pistol', model: 'pistol', sound: 'pistol', magazine: 12, reserve: 60, rate: 4, automatic: false, reload: 1.3, damage: 24, pellets: 1, range: 120,
    spread: 0.012, aimSpread: 0.35, moveSpread: 1.8, bloom: 0.018, bloomRecovery: 0.08, recoil: 0.018, recovery: 0.26,
    aimFov: 0.8, kick: 1.1, falloff: { start: 25, end: 70, min: 0.5 }, multipliers: { head: 2, body: 1, limb: 0.75 }
  },
  smg: {
    id: 'smg', model: 'smg', sound: 'smg', magazine: 30, reserve: 150, rate: 12, automatic: true, reload: 1.8, damage: 15, pellets: 1, range: 90,
    spread: 0.03, aimSpread: 0.5, moveSpread: 1.5, bloom: 0.01, bloomRecovery: 0.12, recoil: 0.009, recovery: 0.22,
    aimFov: 0.78, kick: 0.7, falloff: { start: 15, end: 55, min: 0.45 }, multipliers: { head: 1.75, body: 1, limb: 0.75 }
  },
  rifle: {
    id: 'rifle', model: 'rifle', sound: 'rifle', magazine: 30, reserve: 120, rate: 9, automatic: true, reload: 2.2, damage: 32, pellets: 1, range: 200,
    spread: 0.022, aimSpread: 0.25, moveSpread: 2, bloom: 0.012, bloomRecovery: 0.1, recoil: 0.012, recovery: 0.22,
    aimFov: 0.62, kick: 1.1, falloff: { start: 60, end: 160, min: 0.65 }, multipliers: { head: 2.2, body: 1, limb: 0.8 }
  },
  shotgun: {
    id: 'shotgun', model: 'shotgun', sound: 'shotgun', magazine: 6, reserve: 30, rate: 1.2, automatic: false, reload: 2.6, damage: 11, pellets: 9, range: 45,
    spread: 0.075, aimSpread: 0.7, moveSpread: 1.3, bloom: 0.02, bloomRecovery: 0.1, recoil: 0.055, recovery: 0.34,
    aimFov: 0.85, kick: 2.3, falloff: { start: 6, end: 24, min: 0.15 }, multipliers: { head: 1.5, body: 1, limb: 0.7 }
  }
});

export const NEW_YORK_THEME = defineTheme({
  weapons: WEAPONS,
  order: ['pistol', 'smg', 'rifle', 'shotgun'],
  crewWeapons: ['pistol', 'smg'],
  // Chests, ammo boxes and supply drops around the city
  loot: true
});
