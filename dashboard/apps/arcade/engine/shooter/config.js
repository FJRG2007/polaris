// What a game sets once about itself before it starts: the prefix of everything the engine keeps on the device.

let storagePrefix = 'shooter';
const listeners = new Set();

/** @param {{ storagePrefix: string }} options a short name of the game, unique among the games */
function configureShooter(options) {
  if (!/^[a-z0-9-]{1,32}$/.test(options?.storagePrefix ?? '')) throw new Error('storagePrefix must be a short lowercase name');
  storagePrefix = options.storagePrefix;
  for (const listener of listeners) listener();
}

/** The localStorage key of one of the engine's values. */
const storageKey = (name) => `${storagePrefix}-${name}`;

/** Runs `listener` again whenever a game configures itself, for values read as a module loads. */
function onConfigure(listener) {
  listeners.add(listener);
}

export { configureShooter, onConfigure, storageKey };
