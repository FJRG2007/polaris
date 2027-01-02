// js/weapons.js
// Hitscan weapons as plain data and pure functions, so the rules can be tested without a renderer.
//   magazine / reserve  rounds in the gun and carried; a reload moves the difference over after `reload` seconds
//   rate                rounds per second (automatic weapons fire while the trigger is held)
//   spread              cone half-angle in radians from the hip; aiming multiplies it by `aimSpread`, moving by
//                       `moveSpread`, and every shot adds `bloom` that recovers at `bloomRecovery` per second
//   recoil              camera kick per shot (pitch up, a random yaw), recovered at `recovery` per second
//   damage              per pellet at the body; `pellets` > 1 for the shotgun; `range` in metres


// The climb of sustained fire per weapon class: [pitch, yaw] multiples of `recoil` for the first, second... shot of a
// burst, the last one repeating. A weapon can bring its own as `pattern`.
const RECOIL_PATTERNS = {
  pistol: [[1, 0], [1.1, 0.12], [1.15, -0.1]],
  smg: [[1, 0], [0.9, 0.25], [0.85, 0.35], [0.8, -0.2], [0.8, -0.4], [0.75, 0.15]],
  rifle: [[1, 0], [1.15, 0.08], [1.25, 0.18], [1.05, 0.35], [0.8, 0.45], [0.7, -0.15], [0.7, -0.45], [0.7, -0.2], [0.7, 0.3]],
  shotgun: [[1, 0]],
  sniper: [[1, 0]]
};

function createWeaponState(weapon, { magazine, reserve } = {}) {
  return {
    weapon,
    magazine: magazine ?? weapon.magazine,
    reserve: reserve ?? weapon.reserve,
    nextShotAt: 0,
    reloadingUntil: 0,
    bloom: 0,
    recoilPitch: 0,
    recoilYaw: 0,
    burst: 0,
    lastShotAt: -Infinity,
    triggerWasDown: false
  };
}

/** The cone half-angle a shot leaves within right now. */
function currentSpread(state, { aiming = false, moving = false } = {}) {
  const w = state.weapon;
  return (w.spread + state.bloom) * (aiming ? w.aimSpread : 1) * (moving ? w.moveSpread : 1);
}

function isReloading(state, now) {
  return state.reloadingUntil !== 0 && now < state.reloadingUntil;
}

/** Starts a reload when it would do anything; true if it started. */
function startReload(state, now) {
  const w = state.weapon;
  if (isReloading(state, now) || state.magazine >= w.magazine || state.reserve <= 0) return false;
  state.reloadingUntil = now + w.reload;
  return true;
}

/** Moves rounds from the reserve once a reload's time is up. */
function finishReload(state, now) {
  if (state.reloadingUntil === 0 || now < state.reloadingUntil) return false;
  const moved = Math.min(state.weapon.magazine - state.magazine, state.reserve);
  state.magazine += moved;
  state.reserve -= moved;
  state.reloadingUntil = 0;
  return true;
}

/**
 * The trigger, read once a frame. Returns null when no round leaves, else the shot: one direction offset per pellet
 * (yaw and pitch in radians, uniform over the cone's disc) and the recoil it adds. An empty magazine starts a reload.
 */
function pullTrigger(state, now, { down, aiming = false, moving = false, random = Math.random } = {}) {
  const w = state.weapon;
  const pressed = down && !state.triggerWasDown;
  state.triggerWasDown = !!down;
  finishReload(state, now);
  // An empty gun loads itself, fired or not (a reload given up by changing weapon starts again on the way back)
  if (state.magazine <= 0) startReload(state, now);
  if (!down || (!w.automatic && !pressed)) return null;
  if (isReloading(state, now) || now < state.nextShotAt) return null;
  // Nothing loaded and nothing to load: one click a press
  if (state.magazine <= 0) return pressed ? { empty: true, pellets: [] } : null;
  const spread = currentSpread(state, { aiming, moving });
  const pellets = [];
  for (let i = 0; i < w.pellets; i++) {
    // Uniform over the disc: the radius from a square root, so the centre is not oversampled
    const r = spread * Math.sqrt(random());
    const a = random() * Math.PI * 2;
    pellets.push({ yaw: Math.cos(a) * r, pitch: Math.sin(a) * r });
  }
  state.magazine -= 1;
  state.nextShotAt = now + 1 / w.rate;
  state.bloom = Math.min(state.bloom + w.bloom, w.spread * 3);
  // A pause longer than a couple of rounds starts the pattern over
  state.burst = now - state.lastShotAt > 1.5 / w.rate + 0.12 ? 0 : state.burst + 1;
  state.lastShotAt = now;
  const pattern = w.pattern ?? RECOIL_PATTERNS[w.model] ?? RECOIL_PATTERNS.pistol;
  const [climb, drift] = pattern[Math.min(state.burst, pattern.length - 1)];
  const kickPitch = w.recoil * climb;
  const kickYaw = w.recoil * (drift + (random() - 0.5) * 0.4);
  state.recoilPitch += kickPitch;
  state.recoilYaw += kickYaw;
  if (state.magazine === 0) startReload(state, now + 1 / w.rate);
  return { empty: false, pellets, recoil: { pitch: kickPitch, yaw: kickYaw } };
}

/** Recoil and bloom ease back each frame; returns the camera correction (radians) to apply this frame. */
function recoverRecoil(state, dt) {
  const w = state.weapon;
  const step = w.recovery * dt;
  const back = {
    pitch: Math.sign(state.recoilPitch) * Math.min(Math.abs(state.recoilPitch), step),
    yaw: Math.sign(state.recoilYaw) * Math.min(Math.abs(state.recoilYaw), step)
  };
  state.recoilPitch -= back.pitch;
  state.recoilYaw -= back.yaw;
  state.bloom = Math.max(0, state.bloom - w.bloomRecovery * dt);
  return back;
}

/** Ammo picked up for a weapon already carried, capped at three magazines over its starting reserve. */
function addAmmo(state, rounds) {
  state.reserve = Math.min(state.reserve + rounds, state.weapon.reserve + state.weapon.magazine * 3);
}

export {
  RECOIL_PATTERNS, addAmmo, createWeaponState, currentSpread, finishReload, isReloading, pullTrigger, recoverRecoil, startReload
};
