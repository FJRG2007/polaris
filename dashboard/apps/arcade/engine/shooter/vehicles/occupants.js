// What the people in a car do once it is shot or rammed: police stop, get out and fight; a civilian either runs for it
// on foot or floors it, by temperament. Pure.

/** Officers in a police car. */
export const OFFICERS = 2;
// The share of drivers who leave their car and run; the few above FIGHTS get out armed; the rest drive off
const RUNS = 0.5;
const FIGHTS = 0.92;

/**
 * @param {{ police: boolean, wrecked: boolean, roll: number }} car roll: 0..1, the driver's own temperament
 * @returns {{ action: 'fight'|'run'|'drive'|'down', officers: number, wanted: 'hit'|'takedown' }}
 */
export function occupantPlan({ police, wrecked, roll }) {
  const officers = police ? OFFICERS : 0;
  // A car blown up takes whoever was still in it
  if (wrecked) return { action: 'down', officers, wanted: 'takedown' };
  if (police) return { action: 'fight', officers, wanted: 'takedown' };
  return { action: roll < RUNS ? 'run' : roll > FIGHTS ? 'fight' : 'drive', officers, wanted: 'hit' };
}
