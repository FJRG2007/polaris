# Shooter engine

Third-person shooter parts shared by every Polaris shooter: the player on foot and in vehicles, the camera, the
animated character, weapons, damage, HUD, audio, and keyboard, mouse, gamepad, phone and TV remote input. Nothing in
here names a map or a theme; `build-games.mjs` stops the build if a file here imports a game.

| Folder | Holds |
| --- | --- |
| `player/` | movement, collision, vehicle physics (`PlayerController`) |
| `camera/` | follow cameras with collision, pointer lock |
| `characters/` | the rig, its animation (gait, weapon holds, jump) and the crowd renderer |
| `combat/` | weapon rules, weapon models, effects, crew AI, the shooter and its HUD |
| `input/` | key bindings, gamepad, touch, phone pad, TV remote |
| `audio/` | spatial audio; a game supplies the sound sources |
| `world/`, `vehicles/`, `modes/` | the definitions a game fills in |

## A new shooter

`game/test-arena/` is the whole of one. The least it needs:

```js
configureShooter({ storagePrefix: 'mygame' });   // keys what is kept on the device
setFallbackCatalog(english);                     // the `shooter.*` and `controls.*` words
const world = defineWorld({
  bounds: { minX: -40, maxX: 40, minZ: -40, maxZ: 40 },
  groundHeight: (x, z) => 0,
  spawns: { person: { x: 0, z: 0 } }
});
const theme = defineTheme({ weapons: defineWeapons({ ... }), order: ['blaster'] });
const game = createShooterGame({ scene, canvas, world, theme, mode: practiceMode, colliders });
// every frame
game.update(dt, elapsed);
```

## What a game supplies

- **World** (`world/define-world.js`): bounds, `groundHeight`, spawn points, `surfaceAt`, colliders, shadow and light
  level.
- **Vehicles** (`vehicles/define-vehicle.js`): kind (`car`, `bike`, `heli`), seats, handling, spawn tags and
  `create(controller)`, which builds the meshes. The player controller drives the `car`, `cyclist` and `helicopter`
  modes.
- **Theme** (`combat/define-weapons.js`): the weapons (rules, `model`, `sound`), their key order, what crews carry,
  what lies about the map, the character skins, the HUD colors and the gunshot tones.
- **Mode**: `{ id, spawnInterval, budget(shooter) }` (`modes/`).
- **Audio**: `new WorldAudioSystem(simulation, { createSources })`, where `createSources` returns the map's
  `collect(listener, elapsed)`.
- **Camera views**: an optional `{ presets, place(id, position, target, elapsed) }`.

## Animation

A rig poses itself from how it is moved; nothing is authored per game. To arm one, set `rig.weapon` (the model id),
`rig.longGun`, `rig.aim`, `rig.aimPitch` and, while they apply, `rig.reload`, `rig.kick` and `rig.draw`, then
`rig.hold(model)` after `rig.update`. The hands meet the model at its `grip`, `support` and `magazine` points; the holds
and the jump poses are data in `characters/animation.js`.

## Extension points

- `onImpact(point, surface)` for effects by surface.
- `game.snapshot()` for player networking.
- Weapon models and grip points are keyed by `model` in `combat/weapon-models.js`.

## Not data yet

The key bindings are one fixed set (`input/keybindings.js`), and player networking is each game's own
(Skyline Roam's `remote-players.js`).
