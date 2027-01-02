// The player's health and shield: the shield takes a hit first, and both come back after a while without one. Pure.

import { HEALTH } from './balance.js';

const DEFAULT_VITALS = Object.freeze({
  health: HEALTH.player, shield: HEALTH.shield,
  healthRegen: 8, healthDelay: 5,  // per second, after this many seconds unhurt
  shieldRegen: 6, shieldDelay: 9
});

function createVitals(rules = {}) {
  const r = { ...DEFAULT_VITALS, ...rules };
  return { rules: r, health: r.health, shield: r.shield, hurtAt: -Infinity };
}

/** Takes `amount` off the shield, then off the health. */
function applyDamage(vitals, amount, time) {
  const damage = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  const absorbed = Math.min(vitals.shield, damage);
  vitals.shield -= absorbed;
  const lost = Math.min(vitals.health, damage - absorbed);
  vitals.health -= lost;
  if (damage > 0) vitals.hurtAt = time;
  return { absorbed, lost, dead: vitals.health <= 0 };
}

/** One frame of recovery; nothing comes back to somebody who is down. */
function regenerate(vitals, dt, time) {
  const r = vitals.rules;
  if (vitals.health <= 0) return;
  if (time - vitals.hurtAt > r.healthDelay) vitals.health = Math.min(r.health, vitals.health + r.healthRegen * dt);
  if (time - vitals.hurtAt > r.shieldDelay) vitals.shield = Math.min(r.shield, vitals.shield + r.shieldRegen * dt);
}

export { DEFAULT_VITALS, applyDamage, createVitals, regenerate };
