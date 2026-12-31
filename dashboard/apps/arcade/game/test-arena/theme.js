// The arena's arsenal: two weapons of its own on the engine's rules and models.
import { defineTheme, defineWeapons } from '../../engine/shooter/combat/define-weapons.js';

const weapons = defineWeapons({
  blaster: {
    id: 'blaster', model: 'smg', sound: 'smg', magazine: 40, reserve: 200, rate: 10, automatic: true, reload: 1.5, damage: 25,
    pellets: 1, range: 100, spread: 0.02, aimSpread: 0.4, moveSpread: 1.4, bloom: 0.004, bloomRecovery: 0.1, recoil: 0.01,
    recovery: 0.2, aimFov: 0.75
  },
  scatter: {
    id: 'scatter', model: 'shotgun', sound: 'shotgun', magazine: 8, reserve: 24, rate: 1.5, automatic: false, reload: 2,
    damage: 12, pellets: 8, range: 35, spread: 0.08, aimSpread: 0.7, moveSpread: 1.2, bloom: 0, bloomRecovery: 0.1,
    recoil: 0.05, recovery: 0.15, aimFov: 0.85
  }
});

export const ARENA_THEME = defineTheme({ weapons, order: ['blaster', 'scatter'],
  characters: { player: { girth: 1.1 }, crew: { girth: 1 } },
  hud: { health: '#f59e0b' },
  gunTones: { smg: 3000 }
});
