# Shooter engine

Third-person shooter parts shared by every Polaris shooter: the player on foot and in vehicles, the camera, the
animated character, weapons, damage, HUD, audio, and keyboard, mouse, gamepad, phone and TV remote input. Nothing in
here names a map or a theme; `build-games.mjs` stops the build if a file here imports a game.

| Folder | Holds |
| --- | --- |
| `player/` | movement, collision, vehicle physics (`PlayerController`) |
| `camera/` | follow cameras with collision, pointer lock |
| `characters/` | the rig, its animation (gait, weapon holds, jump) and the crowd renderer |
| `combat/` | weapon rules, weapon models, effects, crew AI, ballistics (`falloff`, `multipliers` and `kick` per weapon), health and shield (`theme.vitals`), damage numbers and the shooter |
| `cosmetics/` | how the outfits and gliders of the locker look (ids in `src/lib/cosmetics`), and what one person wears and flies with |
| `input/` | key bindings, gamepad, touch, phone pad, TV remote |
| `audio/` | spatial audio; a game supplies the sound sources |
| `vehicles/` | vehicle definitions, the ones standing on the map, getting in and out, the prompt |
| `world/`, `modes/` | the definitions a game fills in |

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
  `create(controller)`, which builds the meshes; `doors` and `createParked` are optional. The player controller drives
  the `car`, `cyclist` and `helicopter` modes.
- **Theme** (`combat/define-weapons.js`): the weapons (rules, `model`, `sound`), their key order, what crews carry,
  what lies about the map, the character skins, the HUD colors and the gunshot tones.
- **Mode**: `{ id, spawnInterval, budget(shooter) }` (`modes/`).
- **Audio**: `new WorldAudioSystem(simulation, { createSources })`, where `createSources` returns the map's
  `collect(listener, elapsed)`.
- **Camera views**: an optional `{ presets, place(id, position, target, elapsed) }`.

## Vehicles on the map

Nobody switches vehicle by key: they walk up to one and get in (`vehicles/interaction.js`; the interact binding, and a
prompt that can be tapped). `controller.fleet.setSpots([{ mode, x, z, heading, look }])` lists the ones standing
around; only the nearest are drawn, from a fixed pool, and `look` is handed to the body's `setLook`. The player has one
driveable body per kind: getting into a spot moves it there and leaves a spot where it was. `controller.fleet.traffic`
(`{ nearest(x, z, reach), take(ref) }`) lets slow cars be taken, and their driver runs. Getting out puts the player
beside a clear door, and is refused at speed or in the air. `setMode` and `teleportActiveTo` remain for restoring a
save and for tests; no screen offers them.

## Animation

A rig poses itself from how it is moved; nothing is authored per game. To arm one, set `rig.weapon` (the model id),
`rig.longGun`, `rig.aim`, `rig.aimPitch` and, while they apply, `rig.reload`, `rig.kick` and `rig.draw`, then
`rig.hold(model)` after `rig.update`. The hands meet the model at its `grip`, `support` and `magazine` points; the holds
and the jump poses are data in `characters/animation.js`.

## Gunfire

Every shot, the player's, a crew's or one fed in from elsewhere, goes through `emitShot` (flash, case, report) and
`emitRound` (tracer, impact by surface, whizz), so a new game gets all of it from its theme:

- **Sound** (`audio/weapon-audio.js`): a weapon's `sound` picks its class (pistol, smg, rifle, shotgun) and `gunTones`
  retunes it. Your own shot is flat and carries the action; others are placed with HRTF, crack up close, boom and arrive
  late from afar, and are muffled behind colliders. All samples are synthesized by this project's own code
  (`audio/weapon-samples.js`), so there is no third-party audio and nothing to attribute.
- **Feel**: `recoil` scales the class's pattern (`combat/weapons.js`, or a weapon's own `pattern`); `spread`, `bloom`,
  `moveSpread` and `aimFov` set bloom and the aim zoom.
- **HUD** (`combat/combat-feedback.js`): hit, head and takedown markers, and arcs towards whoever hurts you.
- **Surfaces**: `world.surfaceAt(x, z)` for the ground, a collider's `surface` for walls (`surfaceStyle` in
  `combat/shot-effects.js`).

## Networking shots

`game.shooter.onShot` (or `createShooterGame({ onShot })`) hands over each round the player fires as
`{ weapon, from, to }`, and `game.shooter.remoteShot(shot)` plays one that arrived. No game sends them yet: the room
transport, its rate limit and who decides damage are still to be built.

## Extension points

- `onImpact(point, surface)` for effects by surface.
- `game.snapshot()` for player networking.
- Weapon models and grip points are keyed by `model` in `combat/weapon-models.js`.

## Not data yet

The key bindings are one fixed set (`input/keybindings.js`), and player networking is each game's own
(Skyline Roam's `remote-players.js`).
