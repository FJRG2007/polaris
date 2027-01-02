// A car's windows and who sits behind them. Six panes (0 windshield, 1 rear, 2 and 3 the front sides, 4 and 5 the rear
// sides; even numbers of a side pair are on +x, the driver's), each whole, cracked or gone, packed into one number in
// base three so it costs one value to draw and to send. Pure; the car material reads the same layout (cars.js).

export const PANES = 6;
export const WHOLE = 0;
export const CRACKED = 1;
export const BROKEN = 2;

// Where each seat is in the car's own frame ([+x, up, +z ahead]); seat 0 is the driver's
export const CAR_SEATS = Object.freeze([
  Object.freeze([0.4, 0.55, -0.15]), Object.freeze([-0.4, 0.55, -0.15]),
  Object.freeze([0.4, 0.55, -0.95]), Object.freeze([-0.4, 0.55, -0.95])
]);

/** The pane struck at local (x, z) on a face whose normal leans (nx). */
export function paneAt(x, z, nx, hull) {
  const front = z > (hull.roofFront + hull.roofRear) / 2;
  if (Math.abs(nx) < 0.6) return front ? 0 : 1;
  return (front ? 2 : 4) + (x > 0 ? 0 : 1);
}

export const paneState = (glass = 0, pane) => Math.floor(glass / 3 ** pane) % 3;

/** One round into a pane: whole cracks, cracked shatters. */
export function hitPane(glass = 0, pane) {
  return paneState(glass, pane) === BROKEN ? glass : glass + 3 ** pane;
}

/** Two browsers' words on the same car: each pane as damaged as either has it. */
export function mergeGlass(a = 0, b = 0) {
  let out = 0;
  for (let pane = 0; pane < PANES; pane++) out += Math.max(paneState(a, pane), paneState(b, pane)) * 3 ** pane;
  return out;
}

export const allBroken = () => 3 ** PANES - 1;

/** Where a seat is in the world, for a car at (x, y, z) facing `heading`. */
export function seatAt({ x, y = 0, z, heading }, seat) {
  const [dx, up, dz] = CAR_SEATS[seat] ?? CAR_SEATS[0];
  const sin = Math.sin(heading), cos = Math.cos(heading);
  return { x: x + cos * dx + sin * dz, y: y + up, z: z - sin * dx + cos * dz };
}

// What may be fired from a seat, and how far round, as yaw off the car's own heading (+ is to its +x side)
const DEGREES = Math.PI / 180;

/** Whether `weapon` (its model) can be aimed `yaw` radians off the nose from `seat`. */
export function canShootFromSeat(seat, model, yaw) {
  const turn = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  // The driver has one hand for it: a pistol, out of their own window
  if (seat === 0) return model === 'pistol' && turn >= 40 * DEGREES && turn <= 120 * DEGREES;
  if (model !== 'pistol' && model !== 'smg') return false;
  const side = seat % 2 === 0 ? 1 : -1;
  return turn * side >= 20 * DEGREES && turn * side <= 160 * DEGREES;
}

/** The share of a round's damage that reaches somebody inside: through an open window all of it, metal hardly any. */
export function cabinShare(surface, state) {
  if (surface !== 'glass') return 0.15;
  return state === BROKEN ? 1 : 0.5;
}
