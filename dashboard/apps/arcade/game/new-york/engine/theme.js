// Skyline Roam's look and arsenal, as the engine's shooter takes them.
import { defineTheme, defineWeapons } from '../../../engine/shooter/combat/define-weapons.js';

const WEAPONS = defineWeapons({
  pistol: {
    id: 'pistol', model: 'pistol', sound: 'pistol', magazine: 12, reserve: 60, rate: 4, automatic: false, reload: 1.3, damage: 34, pellets: 1, range: 120,
    spread: 0.012, aimSpread: 0.35, moveSpread: 1.8, bloom: 0.01, bloomRecovery: 0.08, recoil: 0.022, recovery: 0.16,
    aimFov: 0.8
  },
  smg: {
    id: 'smg', model: 'smg', sound: 'smg', magazine: 30, reserve: 150, rate: 12, automatic: true, reload: 1.8, damage: 21, pellets: 1, range: 90,
    spread: 0.03, aimSpread: 0.5, moveSpread: 1.5, bloom: 0.006, bloomRecovery: 0.12, recoil: 0.012, recovery: 0.22,
    aimFov: 0.78
  },
  rifle: {
    id: 'rifle', model: 'rifle', sound: 'rifle', magazine: 30, reserve: 120, rate: 9, automatic: true, reload: 2.2, damage: 30, pellets: 1, range: 200,
    spread: 0.022, aimSpread: 0.25, moveSpread: 2, bloom: 0.006, bloomRecovery: 0.1, recoil: 0.018, recovery: 0.2,
    aimFov: 0.62
  },
  shotgun: {
    id: 'shotgun', model: 'shotgun', sound: 'shotgun', magazine: 6, reserve: 30, rate: 1.2, automatic: false, reload: 2.6, damage: 14, pellets: 9, range: 45,
    spread: 0.075, aimSpread: 0.7, moveSpread: 1.3, bloom: 0, bloomRecovery: 0.1, recoil: 0.06, recovery: 0.14,
    aimFov: 0.85
  }
});

export const NEW_YORK_THEME = defineTheme({
  weapons: WEAPONS,
  order: ['pistol', 'smg', 'rifle', 'shotgun'],
  crewWeapons: ['pistol', 'smg']
});
