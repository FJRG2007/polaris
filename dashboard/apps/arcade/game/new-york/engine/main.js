// First: the loading screen runs before any module that waits on the city data
import "./setup.js";
import { enterStage, hideLoadingScreen, showFailure } from "./loading-screen.js";
import * as THREE from "three/webgpu";
import {
    pass,
    mrt,
    output,
    normalView,
    positionView,
    metalness,
    roughness,
    vec2,
    vec4,
    smoothstep
} from "three/tsl";
import { ssr } from "three/addons/tsl/display/SSRNode.js";
import { createPostProcessing } from "./post-processing.js";
import { ClusteredLighting } from "three/addons/lighting/ClusteredLighting.js";
import { drawOnlyCompiled } from "./async-pipelines.js";
import {
    PRESETS,
    learnAutoQuality,
    readQualitySetting,
    renderScale,
    resolveQuality,
    saveQualitySetting,
    setCastLightShare
} from "./quality.js";
import {
    getLocationLabel,
    isTypingInField,
    ROADS,
    NYC_LANDMARKS,
} from "./city-config.js";
import { buildCityGrid } from "./city-grid.js";
import { buildBoroughs } from "./boroughs.js";
import { buildLandmarks } from "./landmarks.js";
import { buildCityBlocks } from "./buildings.js";
import { buildStreetDetails } from "./street-details.js";
import { createTrafficSystem, createHighwayTraffic } from "./traffic.js";
import { buildRoadPaint } from "./road-paint.js";
import { ThirdPersonControllerManager } from "./controllers.js";
import { createLooseProps } from "./loose-props.js";
import { createHudLayout } from "../../../engine/shooter/ui/hud-layout.js";
import { TouchControls } from "../../../engine/shooter/input/touch-controls.js";
import { GamepadControls } from "../../../engine/shooter/input/gamepad-controls.js";
import { buttonLabel } from "../../../src/lib/controllers/profiles.ts";
import { StartScreen } from "../../shared/start-screen.js";
import { PhonePad } from "../../../engine/shooter/input/phone-pad.js";
import { TvRemote } from "../../../engine/shooter/input/tv-remote.js";
import { CameraSystem } from "../../../engine/shooter/camera/cameras.js";
import { NEW_YORK_VIEWS } from "./scenic-cameras.js";
import { LightingSystem } from "./lighting.js";
import { NYCMapSystem } from "./nyc-map.js";
import { setupSceneCulling, updateSceneCulling } from "./scene-culling.js";
import { setBuildBudget, yieldToHost } from "./build-slice.js";
import { WorldAudioSystem } from "../../../engine/shooter/audio/audio-system.js";
import { CityAudioSources } from "./audio-sources.js";
import { createRemotePlayers } from "./remote-players.js";
import { Avatar } from "../../../engine/shooter/cosmetics/avatar.js";
import { SharedWorld } from "../../../engine/shooter/net/shared-world.js";
import { onPlayers, onWorldEvent, sessionSelf, shareEvent, matchSession, onMatchSession, onRoomsChange, openRooms, shareMatch, reportFailure, reportProgress, reportReady, roomsState, shareState, onTv, playerLook, equipLook, onLook } from "../../../engine/shooter/embed.js";
import { formatNumber, onLocaleChange, t } from "../../../engine/shooter/i18n.js";
import { hudReadout } from "../../../engine/shooter/player/player-rules.js";
import { handleInteractKey, interact, interaction } from "../../../engine/shooter/vehicles/interaction.js";
import { VehiclePrompt } from "../../../engine/shooter/vehicles/prompt.js";
import { createHelipad, parkingSpots } from "./parking.js";
import { NEW_YORK_WORLD } from "./world.js";
import { overlapsFootprints } from "../../../engine/shooter/world/arrival-placement.js";
import { bryantParkLawn } from "./landmarks.js";
import { BODY_SPECS } from "./cars.js";
import { GameMenu } from "../../../engine/shooter/ui/game-menu.js";
import { MatchLobby } from "../../../engine/shooter/ui/match-lobby.js";
import { LobbyScene } from "../../../engine/shooter/ui/lobby-scene.js";
import { InventoryScreen } from "../../../engine/shooter/ui/inventory-screen.js";
import { MatchDirector } from "../../../engine/shooter/modes/director.js";
import { bindings, canonical, keyLabel } from "../../../engine/shooter/input/keybindings.js";
import { installBrowserGuards } from "./browser-defaults.js";
import { startRenderer } from "./graphics-start.js";
import { Shooter } from "../../../engine/shooter/combat/shooter.js";
import { wantedMode } from "../../../engine/shooter/modes/wanted.js";
import { NEW_YORK_THEME } from "./theme.js";
import { createPoliceBody, createWreckBody } from "./police-units.js";
import { createArenaKit } from "./arena-kit.js";

// js/main.js
// Main entry point for New York City (Midtown Manhattan) in Three.js WebGPURenderer & TSL (three.js, bundled by the app build)

// The start-up phases the host's progress bar counts while the city is built (`markInit` labels)
// Milliseconds a start-up builder runs before it hands the thread back (build-slice.js)
const LOADING_BUILD_BUDGET = 45;
// Milliseconds of pipeline building per frame (async-pipelines.js): behind the loading screen, then while playing. A
// frame also draws the city and may overshoot by one node graph, so the loading budget stays well under the build
// budget for the frame to hand the page that frames the game its turn within about 100 ms
const LOADING_PIPELINE_BUDGET = 15;
const PLAYING_BUILD_BUDGET = 6;

const BUILD_STEPS = [
    "renderer",
    "lighting",
    "cityGrid",
    "boroughs",
    "landmarks",
    "blocks",
    "streetDetails",
    "traffic",
    "roadPaint",
    "controllers",
    "culling",
    "postFX",
    "ui"
];

async function initApp() {
    installBrowserGuards();
    const container = document.getElementById("canvas-container");
    // The city data is in (nyc-geodata.js holds every module that needs it until it is): the build starts
    enterStage("build");

    // 1. Initialize Three.js WebGPURenderer with 32-bit float reversedDepthBuffer.
    // Firefox WebGL2 incurs a heavy renderbufferStorageMultisample + blitFramebuffer stall
    // on multisampled floating-point MRT post-processing render targets, so disable MSAA on Firefox.
    const isFirefox = typeof navigator !== "undefined" && /Firefox\//.test(navigator.userAgent);
    // Made before any menu, so its keys are read first. Until the city can be played it has nothing to do, and Back
    // falls through to the TV app, which leaves
    const tvRemote = new TvRemote({ enabled: onTv() });
    const createRenderer = (forceWebGL) => {
        const made = new THREE.WebGPURenderer({
            // A television's chip pays dearly for every extra sample
            antialias: !isFirefox && !onTv(),
            powerPreference: "high-performance",
            reversedDepthBuffer: true,
            forceWebGL
        });
        made.setPixelRatio(1.0);
        made.setSize(window.innerWidth, window.innerHeight);
        made.shadowMap.enabled = true;
        // Point and spot lights alike are clustered (three.js r187 bins spot cones too): no lit shader unrolls the city's
        // light pools, headlights and street lamps included
        made.lighting = new ClusteredLighting(256, 32, 28, 48);
        container.appendChild(made.domElement);
        return made;
    };

    // Start-up phase timings (logged once as "[init] ...") to keep load-time regressions traceable
    let initTimings = [];
    let initMark = performance.now();
    const markInit = (label) => {
        const now = performance.now();
        if (initTimings) initTimings.push(`${label} ${Math.round(now - initMark)}ms`);
        performance.mark(`init:${label}`);
        initMark = now;
        const step = BUILD_STEPS.indexOf(label);
        if (step >= 0) reportProgress("build", (step + 1) / BUILD_STEPS.length);
    };
    // Hands the main thread back between start-up phases: the game shares it with the page that frames it, so without
    // this the whole tab (and the host's progress bar) froze until the city was built (a plain task, not
    // scheduler.yield(), whose continuation would run ahead of the host's progress messages)
    const stepDone = (label) => {
        markInit(label);
        return yieldToHost();
    };
    // The builders hand the thread back the same way within a phase, once a slice has run for the build budget
    setBuildBudget(LOADING_BUILD_BUDGET);

    let renderer;
    try {
        // WebGPU, or WebGL 2 when WebGPU says no or never answers (graphics-start.js)
        // A television's WebView has no WebGPU worth eight seconds of waiting
        renderer = await startRenderer(createRenderer, onTv() ? { webgpuMs: 2000 } : {});
    } catch (e) {
        reportFailure("graphics");
        showFailure("graphics");
        throw e;
    }
    // A graphics device the browser or the system resets stops the city where it stands: before the first frame the
    // load reports a failure, after it the loop stops and the loading screen comes back with Reload. A device released
    // on purpose (the page going away) is not a failure.
    let graphicsLost = false;
    const onGraphicsLost = () => {
        graphicsLost = true;
        reportFailure("graphics");
        renderer.setAnimationLoop(null);
        showFailure("lost");
    };
    renderer.backend.device?.lost?.then((info) => {
        if (info.reason === "destroyed") return;
        console.error(`[gpu] device lost: ${info.message}`);
        onGraphicsLost();
    });
    renderer.domElement.addEventListener("webglcontextlost", (event) => {
        console.error("[gpu] WebGL context lost");
        event.preventDefault();
        onGraphicsLost();
    });
    // From here on a draw whose pipeline is not built yet waits for it instead of stalling the frame (async-pipelines.js)
    const viewPosition = new THREE.Vector3();
    const pipelineGate = drawOnlyCompiled(renderer, { near: () => viewPosition });
    pipelineGate.setBudget(LOADING_PIPELINE_BUDGET);
    const qualitySetting = readQualitySetting();
    const quality = resolveQuality(qualitySetting, renderer, onTv());
    const preset = PRESETS[quality];
    setCastLightShare(preset.castLights);
    renderer.shadowMap.enabled = preset.shadows;
    // The level's render scale: Low draws fewer pixels and upscales, Ultra supersamples a high-density screen
    const density = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
    // The drawing buffer may never outgrow what the graphics card can hold: an ultrawide screen at full size and a
    // supersampled level asked for more than that, and the city went black until the level was lowered
    const largestTexture = () => {
        const gpu = renderer.backend.device?.limits?.maxTextureDimension2D;
        const gl = renderer.backend.gl;
        const found = gpu ?? gl?.getParameter?.(gl.MAX_TEXTURE_SIZE);
        return Number.isFinite(found) && found > 0 ? found : 4096;
    };
    const applyScale = () => {
        const wanted = renderScale(preset.resolutionScale, density, window.innerWidth, onTv());
        const side = Math.max(window.innerWidth, window.innerHeight, 1);
        renderer.setPixelRatio(Math.min(wanted, largestTexture() / side));
    };
    applyScale();
    console.log(
        `[init] quality ${quality} (${qualitySetting}), ${renderer.backend.isWebGPUBackend ? "WebGPU" : "WebGL2"}`
    );
    await stepDone("renderer");

    // 2. Scene, atmosphere and lighting
    const scene = new THREE.Scene();
    const lightingSystem = new LightingSystem(scene, renderer);
    lightingSystem.sunLight.castShadow = preset.shadows;
    lightingSystem.configureShadows(preset, renderer);
    await stepDone("lighting");

    // 3. Build Manhattan Geography, Iconic Landmarks, Blocks, Street Details & Traffic
    const cityGrid = await buildCityGrid(scene);
    await stepDone("cityGrid");
    const boroughs = await buildBoroughs(scene, { sidewalks: cityGrid.sidewalks });
    await stepDone("boroughs");
    const { colliders: landmarkColliders } = buildLandmarks(scene);
    await stepDone("landmarks");
    const cityBlocks = await buildCityBlocks(scene, landmarkColliders);
    await stepDone("blocks");
    const allColliders = [
        ...landmarkColliders,
        ...cityBlocks.colliders,
        ...boroughs.colliders,
        ...(cityGrid.colliders || [])
    ];

    const streetDetails = await buildStreetDetails(scene, allColliders);
    await stepDone("streetDetails");
    let looseProps = null;
    // Buildings turned along non-grid streets have oriented colliders whose world bounds reach past their lots: they stay
    // inside the property line anyway, so the road network (lanes & sidewalks) doesn't need them.
    // Elevated building sections that clear even a bus don't obstruct ground traffic.
    const trafficSystem = await createTrafficSystem(scene, cityGrid.sidewalks, [
        ...cityGrid.footprints,
        ...streetDetails.footprints,
        ...allColliders.filter((c) => !c.obb && (c.minY ?? 0) < 3.5)
    ]);
    await stepDone("traffic");
    // Everything standing about blocks a body and stops a round; the road network above was laid out without it
    allColliders.push(...cityGrid.solids, ...streetDetails.solids);
    const highwayTraffic = createHighwayTraffic(scene, cityGrid.highwayLanes);
    await yieldToHost();
    buildRoadPaint(scene, trafficSystem.network, cityGrid.roadPaint);
    await stepDone("roadPaint");

    // 4. Initialize Third-Person Controllers (Person, Car, Cyclist, Helicopter) & Multi-Camera System
    const controllerManager = new ThirdPersonControllerManager(scene, allColliders);
    let helipad = null;
    // The standing vehicles as they were placed: for a session, each with the same id in every browser, and for alone
    let sharedLayout = [];
    let soloSpots = [];
    // Parked cars, bikes at their racks and the helicopter on its pad; a new player starts on foot beside the taxi
    function placeVehicles() {
        const furniture = streetDetails.footprints.filter((f) => !f.pedestrianOnly);
        const clear = (x, z, radius, sidewalk) => {
            if (!sidewalk && controllerManager.getGroundHeight(x, z) > 0.05) return false;
            if (overlapsFootprints(furniture, x, z, radius)) return false;
            return !overlapsFootprints(controllerManager.nearColliders(x, z, radius), x, z, radius);
        };
        const spots = parkingSpots(trafficSystem.network.edges, clear).map((s, i) => ({ ...s, id: `spot:${i}` }));
        sharedLayout = spots.slice();
        const spawn = NEW_YORK_WORLD.spawns.person;
        const nearest = (mode) => {
            const distance = (s) => Math.hypot(s.x - spawn.x, s.z - spawn.z);
            const best = spots.filter((s) => s.mode === mode).sort((a, b) => distance(a) - distance(b))[0];
            if (best) {
                spots.splice(spots.indexOf(best), 1);
                sharedLayout[sharedLayout.findIndex((s) => s.id === best.id)] = { ...best, id: `${mode}:home` };
            }
            return best;
        };
        for (const mode of ["car", "cyclist"]) {
            const spot = nearest(mode);
            if (spot) controllerManager.moveBody(mode, spot.x, spot.z, spot.heading);
        }
        const lawn = bryantParkLawn;
        const target = lawn ? { x: (lawn.minX + lawn.maxX) / 2, z: (lawn.minZ + lawn.maxZ) / 2 } : spawn;
        controllerManager.activeMode = "helicopter";
        helipad = controllerManager.findTeleportPosition(target.x, target.z, 0, 0.25) ?? target;
        controllerManager.activeMode = "person";
        controllerManager.moveBody("helicopter", helipad.x, helipad.z, 0);
        scene.add(createHelipad(helipad.x, controllerManager.getGroundHeight(helipad.x, helipad.z), helipad.z));
        const beside = controllerManager.placeBeside("car");
        const person = controllerManager.entities.person;
        person.position.set(beside.x, controllerManager.getGroundHeight(beside.x, beside.z), beside.z);
        person.heading = controllerManager.entities.car.heading;
        sharedLayout.push({ id: "helicopter:home", mode: "helicopter", x: helipad.x, z: helipad.z, heading: 0 });
        soloSpots = spots;
        controllerManager.fleet.setSpots(spots.map((s) => ({ ...s })));
        controllerManager.fleet.traffic = trafficSystem.takeable;
        trafficSystem.setRoadblocks(() => controllerManager.fleet.roadblocks());
    }
    // A mode switch lands a car or bicycle on the nearest clear lane, and nothing lands on traffic or street furniture
    controllerManager.setArrivalContext({
        edges: trafficSystem.network.edges,
        vehicles: () => [...trafficSystem.cars, ...trafficSystem.buses],
        footprints: streetDetails.footprints
    });
    placeVehicles();
    // Reuse teleport placement so saved players return at rest, close to their last positions.
    // A restart carries the player in its address (`?resume=`): framed in a call the page is sandboxed, has an opaque
    // origin and so no storage, and the restart would otherwise put everybody back at the start
    try {
        const resume = new URLSearchParams(location.search).get("resume");
        const saved = JSON.parse(resume ?? localStorage.getItem("nyc-player-state"));
        if (saved?.version === 1) {
            for (const mode of Object.keys(controllerManager.entities)) {
                const p = saved.entities?.[mode];
                if (!p || ![p.x, p.y, p.z, p.heading].every(Number.isFinite)) continue;
                controllerManager.setMode(mode);
                controllerManager.teleportActiveTo(p.x, p.z, p.heading, p.y);
                const { body, color } = p.look ?? {};
                if (Object.hasOwn(BODY_SPECS, body) && Number.isInteger(color) && color >= 0 && color <= 0xffffff) {
                    controllerManager.entities[mode].setLook?.({ body, color });
                }
            }
            controllerManager.setMode(
                Object.hasOwn(controllerManager.entities, saved.activeMode)
                    ? saved.activeMode
                    : "person"
            );
            // A save from when the helicopter could be left in the air
            const heli = controllerManager.entities.helicopter;
            if (controllerManager.activeMode !== "helicopter" && heli.position.y - controllerManager.getGroundHeight(heli.position.x, heli.position.z) > 1) {
                controllerManager.moveBody("helicopter", helipad.x, helipad.z, 0);
            }
        }
    } catch {
        /* Missing or unavailable storage does not prevent playing. */
    }

    controllerManager.fleet.clearParkedBodies();

    function playerState() {
        const entities = Object.fromEntries(
            Object.entries(controllerManager.entities).map(([mode, entity]) => [
                mode,
                {
                    x: entity.position.x,
                    y: entity.position.y,
                    z: entity.position.z,
                    heading: entity.heading,
                    look: entity.look
                }
            ])
        );
        return JSON.stringify({ version: 1, activeMode: controllerManager.activeMode, entities });
    }

    let director = null;
    function savePlayerState() {
        // Inside a match the player is wherever the match put them, not where they left the city
        if (director?.quiet) return;
        try {
            localStorage.setItem("nyc-player-state", playerState());
        } catch {
            /* Storage may be disabled or full. */
        }
    }

    const cameraSystem = new CameraSystem(renderer.domElement, controllerManager, NEW_YORK_VIEWS);
    // The world shared with others in a session (net/shared-world.js), made once the match screen is there
    let sharedWorld = null;
    const remotePlayers = createRemotePlayers(
        scene,
        (x, z) => controllerManager.getGroundHeight(x, z),
        (id) => Boolean(sharedWorld?.active && sharedWorld.dead.has(id)),
        (id) => (sharedWorld?.active ? sharedWorld.held(id) : null),
        (id) => (sharedWorld?.active ? sharedWorld.wear(id) : null),
        quality === "low" ? 1 : 2
    );
    // What this player wears: their own rig in the city, in a drop and after a change in the locker
    const selfAvatar = new Avatar(scene, { detail: quality === "low" ? 1 : 2 });
    const wardrobe = { get: playerLook, set: equipLook };
    function dressSelf() {
        const rig = controllerManager.entities.person?.rig;
        if (rig) selfAvatar.dress(rig, playerLook());
    }
    // Shown at once, behind a menu too
    onLook(() => {
        const person = controllerManager.entities.person;
        dressSelf();
        if (!person?.crowd?.lods.some((l) => l.count > 0)) return;
        person.crowd.begin();
        person.crowd.add(person.rig, 0);
        person.crowd.end();
        selfAvatar.sync(true);
    });
    const touchControls = new TouchControls(controllerManager);
    const soundButton = document.getElementById("btn-sound");
    const audioSystem = new WorldAudioSystem(
        { controllerManager, trafficSystem, highwayTraffic, streetDetails },
        {
            createSources: (simulation) => new CityAudioSources(simulation),
            onStateChange: updateSoundButton,
            // The player's own hits shake a gamepad that can (the listener sees every collision in the city)
            onImpact: (impact) => {
                const player = controllerManager.getActiveEntity();
                if (player && (impact.a === player || impact.b === player))
                    gamepadControls?.impact(impact.speed);
            }
        }
    );
    function updateSoundButton() {
        if (!soundButton) return;
        soundButton.disabled = !audioSystem.supported;
        soundButton.setAttribute("aria-pressed", String(audioSystem.enabled));
        const label = t(audioSystem.enabled ? "toolbar.mute" : "toolbar.unmute");
        soundButton.setAttribute("aria-label", label);
        soundButton.title = audioSystem.supported ? `${label} [N]` : t("toolbar.noAudio");
        soundButton
            .querySelector("use")
            .setAttribute("href", audioSystem.enabled ? "#i-sound" : "#i-sound-off");
        gameMenu?.refresh();
    }
    let gameMenu = null;
    let startScreen = null;
    let lobby = null;
    soundButton?.addEventListener("click", () => audioSystem.setEnabled(!audioSystem.enabled));
    updateSoundButton();
    // pagehide also covers navigation away on mobile; preserve the context across back-forward cache restores.
    window.addEventListener("pagehide", (event) => {
        savePlayerState();
        if (!event.persisted) audioSystem.dispose();
    });
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) savePlayerState();
    });
    await stepDone("controllers");

    // Island-wide static geometry: chunk & distance-cull the small props, shadow stand-ins for the big casters
    // (scene-culling.js)
    const cullingRoots = [
        "ManhattanCityGrid",
        "ManhattanCityBlocks",
        "ManhattanStreetDetails",
        "ManhattanLandmarks",
        "Boroughs",
        "RoadMarkings"
    ]
        .map((name) => scene.getObjectByName(name))
        .filter(Boolean);
    await setupSceneCulling(scene, cullingRoots, lightingSystem.sunLight.shadow);
    await stepDone("culling");

    // Initialize static world matrices once, including the chunks and shadow proxies created above.
    // Crowd, tree and building-detail animation changes instance/pose buffers, not Object3D transforms.
    const dynamicRoots = [
        trafficSystem.group,
        highwayTraffic.group,
        scene.getObjectByName("StoreClusteredLights"),
        scene.getObjectByName("StreetClusteredLights"),
        ...Object.values(controllerManager.entities).map((entity) => entity.mesh),
        controllerManager.entities.cyclist.helmet
    ];
    scene.updateMatrixWorld(true);
    scene.matrixWorldAutoUpdate = false;

    // 5. TSL RenderPipeline with Half-Res Screen Space Reflections (SSRNode), Bloom & Filmic Toning
    //    Fade out distant and matte surfaces so SSR spends its rays on visible glossy reflections.
    const scenePass = pass(scene, cameraSystem.camera);
    // The multisampled colour attachments (output, normal, metalRough) only need resolving, never storing: discarding
    // them spares the GPU writing 3 x 4 samples per pixel to memory every frame (transient, memoryless attachments where
    // the browser supports them). The multisampled depth stays stored: SSR reads it.
    scenePass.renderTarget.storeMultisampledColorBuffer = false;
    // The reflections (High) need the scene's normals and roughness as well: the other levels draw colour alone
    const scenePassColor = scenePass.getTextureNode("output");
    let sceneMRT = null;
    let reflections = vec4(0);
    if (preset.reflections) {
        const ssrFade = smoothstep(360.0, 180.0, positionView.z.negate());
        const maxSSRRoughness = 0.75;
        sceneMRT = mrt({
            output: output,
            normal: normalView,
            metalRough: vec2(
                roughness.lessThan(maxSSRRoughness).select(metalness.mul(ssrFade), 0),
                roughness
            )
        });
        sceneMRT.setBlendMode("normal", new THREE.BlendMode(THREE.MaterialBlending));
        sceneMRT.setBlendMode("metalRough", new THREE.BlendMode(THREE.MaterialBlending));
        scenePass.setMRT(sceneMRT);

        const scenePassDepth = scenePass.getTextureNode("depth");
        const scenePassNormal = scenePass.getTextureNode("normal");
        const scenePassMetalRough = scenePass.getTextureNode("metalRough");

        const ssrPass = ssr(scenePassColor, scenePassDepth, scenePassNormal, {
            metalnessNode: scenePassMetalRough.r,
            roughnessNode: scenePassMetalRough.g,
            camera: cameraSystem.camera
        });
        ssrPass.resolutionScale = 0.5;
        ssrPass.blurQuality = 1;
        ssrPass.maxDistance.value = 42;
        ssrPass.thickness.value = 0.85;
        // Fewer coarse steps, then refine detected hits to keep reflection edges precise.
        ssrPass.quality.value = 0.25;
        ssrPass.binaryRefine = true;
        ssrPass.intensity.value = 0.5;
        ssrPass.screenEdgeFadeBlack = true;

        // Roughness mip blur must not spread reflections back onto matte or nonreflective surfaces.
        const reflectionMask = scenePassMetalRough.r
            .greaterThan(0)
            .select(smoothstep(maxSSRRoughness, 0.55, scenePassMetalRough.g), 0);
        reflections = ssrPass.mul(reflectionMask);
    } else {
        // Without reflections the pass draws colour alone, but the decal, lamp-pool and flare materials still carry an MRT
        // of their own (normal, metalRough). Without a scene MRT three would use it in place of the colour output, find
        // none of its targets in the pass and emit an empty WGSL output struct, so those pipelines failed to compile.
        // Merged into this one, their colour is kept and the targets the pass does not have are dropped.
        scenePass.setMRT(mrt({ output }));
    }
    const colorGrade = createPostProcessing(renderer, scenePassColor, reflections, {
        bloom: preset.bloom,
        depth: scenePass.getTextureNode("depth"),
        viewZ: scenePass.getViewZNode(),
        normal: sceneMRT ? scenePass.getTextureNode("normal") : null,
        camera: cameraSystem.camera,
        ao: preset.ao && !!sceneMRT,
        shafts: preset.shafts,
        motionBlur: preset.motionBlur
    });
    const renderPipeline = new THREE.RenderPipeline(renderer, colorGrade.outputNode);
    // The grade ends with the display transform and its dither (post-processing.js)
    renderPipeline.outputColorTransform = false;
    // Weapons, crews and the wanted level, on foot and from the driver's seat (shooter.js)
    const shooter = new Shooter({
        theme: NEW_YORK_THEME,
        mode: wantedMode,
        scene,
        cameraSystem,
        controllerManager,
        colliders: allColliders,
        canvas: renderer.domElement,
        damage: colorGrade.damage,
        soundOn: () => audioSystem.enabled,
        volume: () => audioSystem.volume,
        quality
    });
    // What vehicles knock about on the sidewalks
    looseProps = createLooseProps(scene, streetDetails.looseProps, (x, z) => controllerManager.getGroundHeight(x, z));
    // Passers-by can be shot and punched, and nobody walks through anybody (separation.js)
    shooter.civilians = trafficSystem.civilians;
    shooter.civilians.blocked = (x, z) => shooter.blocked(x, z);
    shooter.civilians.onRam = () => shooter.heat("takedown");
    controllerManager.ejectDriver = (car, from) => shooter.ejectDriver(car, from);
    // Drivers who are shot at or rammed stop or floor it (vehicles/occupants.js)
    shooter.traffic = trafficSystem.takeable;
    // The police drive the same streets as everybody else (modes/police.js)
    shooter.roads = () => trafficSystem.network.nodes;
    shooter.unitBody = createPoliceBody;
    shooter.wreckBody = createWreckBody;
    shooter.arenaKit = createArenaKit;
    // On foot, for keeping bodies apart; with `all`, who sits in which car (vehicles/seated.js)
    shooter.others = (want) => (want?.all ? remotePlayers.sitters() : remotePlayers.list().filter((p) => p.mode === "person"));
    await stepDone("postFX");

    // Arenas hide the whole city, and no match but the open city has traffic or passers-by
    const trafficGroups = [trafficSystem.group, highwayTraffic.group];
    const cityGroups = cullingRoots;
    director = new MatchDirector({
        scene,
        shooter,
        controllerManager,
        cameraSystem,
        colliders: allColliders,
        dropCenter: NEW_YORK_WORLD.spawns.person,
        avatar: selfAvatar,
        detail: quality === "low" ? 1 : 2,
        hide: ({ city, traffic }) => {
            for (const group of cityGroups) group.visible = !city;
            for (const group of trafficGroups) group.visible = !traffic;
            document.body.classList.toggle("in-arena", city);
        }
    });

    // 6. Wire UI Controls (Strictly using safe DOM APIs: textContent, classList, addEventListener)
    const cameraButtons = document.querySelectorAll("[data-camera]");
    const timeButtons = document.querySelectorAll("[data-time]");
    const hudToggleBtn = document.getElementById("btn-toggle-hud");

    const elMode = document.getElementById("hud-active-mode");
    const elCamera = document.getElementById("hud-active-camera");
    const elSpeed = document.getElementById("hud-speed");
    const elSpeedMeter = document.getElementById("hud-speed-meter");
    const elAltitude = document.getElementById("hud-altitude");
    const elLocation = document.getElementById("hud-location");
    const elControlsHint = document.getElementById("hud-controls-hint");
    const gamepadControls = new GamepadControls(controllerManager, cameraSystem, {
        onInteract: () => useVehicle(),
        onCycleCamera: cycleCamera,
        onToggleMap: () => mapSystem.toggleFullMap(!mapSystem.isFullMapOpen),
        onCloseMap: () => mapSystem.toggleFullMap(false),
        onHorn: () => audioSystem.honk(controllerManager.getActiveEntity()),
        onSignal: (side) => controllerManager.signalTurn(side),
        onHazard: () => controllerManager.toggleHazard(),
        onPadChange: ({ connected, name }) => {
            showPadNotice(
                t(connected ? "controls.padConnected" : "controls.padDisconnected", {
                    name: name || t("controls.gamepad")
                })
            );
            gameMenu?.refresh();
            startScreen?.refresh();
        }
    });
    // A gamepad plugged in, paired or lost says so for a few seconds. It is a manual popover, shown afresh each time, so it
    // lands in the top layer above the menu's modal dialog too.
    const padNotice = document.getElementById("pad-notice");
    let padNoticeTimer = 0;
    function showPadNotice(text) {
        if (!padNotice) return;
        padNotice.textContent = text;
        try {
            if (padNotice.matches(":popover-open")) padNotice.hidePopover();
            padNotice.showPopover();
        } catch {
            padNotice.hidden = false;
        }
        clearTimeout(padNoticeTimer);
        padNoticeTimer = setTimeout(() => {
            try {
                padNotice.hidePopover();
            } catch {
                padNotice.hidden = true;
            }
        }, 4000);
    }

    // Keyboard guide for each mode: [keys, action] (the action is a key of controls.<mode>; 'Drag' is the mouse)
    const controlHints = {
        person: [
            [["W", "A", "S", "D"], "move"],
            [["Shift"], "sprint"],
            [["Space"], "up"],
            [["C", "Ctrl"], "crouch"],
            [["Shift", "C"], "slide"],
            [["E"], "enter"],
            [["RightClick"], "aim"],
            [["Click"], "fire"],
            [["Click"], "lock"],
            [["Drag"], "orbit"]
        ],
        car: [
            [["W", "S"], "move"],
            [["A", "D"], "turn"],
            [["Space"], "handbrake"],
            [["RightClick"], "aim"],
            [["Click"], "fire"],
            [["E"], "exit"],
            [["B"], "horn"],
            [["Z", "C"], "signal"],
            [["X"], "hazard"],
            [["Drag"], "orbit"]
        ],
        cyclist: [
            [["W", "S"], "move"],
            [["A", "D"], "turn"],
            [["Space"], "handbrake"],
            [["E"], "exit"],
            [["Drag"], "orbit"]
        ],
        helicopter: [
            [["W", "S"], "move"],
            [["A", "D"], "turn"],
            [["Space"], "up"],
            [["E"], "exit"],
            [["Q", "C"], "down"],
            [["Shift"], "turbo"],
            [["Click"], "lock"],
            [["Drag"], "orbit"]
        ]
    };
    const keyName = (key) =>
        key === "Drag"
            ? t("controls.drag")
            : key === "Click"
              ? t("controls.click")
              : key === "RightClick"
                ? t("controls.rightClick")
                : key;
    // On foot a row shows the keys the player has bound
    const BOUND = {
        W: "forward", A: "left", S: "backward", D: "right", Shift: "sprint", Space: "jump", C: "crouch",
        RightClick: "aim", Click: "fire", E: "interact", F: "exit", M: "map", Tab: "inventory", P: "menu", Q: "shield"
    };
    const boundName = (key) => (BOUND[key] ? keyLabel(bindings.keys[BOUND[key]], t) : keyName(key));
    const modeHints = (mode) =>
        (controlHints[mode] || []).map(([keys, action]) => [
            keys.map((mode === "person" && action !== "lock") || action === "exit" ? boundName : keyName),
            t(`controls.${mode}.${action}`)
        ]);
    // The menu's Controls page: this mode's keys, the ones that work everywhere, and the gamepad's - first, under the pad's
    // name, while one is connected
    function controlSections(mode) {
        const driving = mode === "car" || mode === "cyclist";
        const keyboard = [
            { title: t(`modes.${mode}`), rows: modeHints(mode) },
            {
                title: t("controls.general"),
                rows: [
                    [["1", "2", "3", "4", "5"], t("controls.weapons")],
                    [[boundName("Tab"), "I"], t("shooter.inventory.title")],
                    [[boundName("Q")], t("shooter.inventory.use")],
                    [[boundName("E")], t("controls.enter")],
                    [[boundName("E"), boundName("F")], t("controls.exit")],
                    [["T"], t("shooter.vehicle.seat")],
                    [["V"], t("controls.camera")],
                    [["Shift", "V"], t("controls.cameraBack")],
                    [["M"], t("controls.map")],
                    [["H"], t("controls.hud")],
                    [["N"], t("controls.sound")],
                    [[boundName("P"), "Esc"], t("controls.menu")]
                ]
            }
        ];
        const pad = gamepadControls.connected;
        // Each button by what this pad's family prints on it
        const b = (index) => {
            const label = buttonLabel(gamepadControls.family, index);
            if (label.kind === "text") return label.text;
            if (label.kind === "shape") return t(`controls.shape.${label.shape}`);
            return t(`controls.position.${label.direction}`);
        };
        const gamepad = {
            title:
                pad && gamepadControls.padName
                    ? t("controls.gamepadNamed", { name: gamepadControls.padName })
                    : t("controls.gamepad"),
            rows: [
                [[t("controls.leftStick")], t("controls.padMove")],
                [[t("controls.rightStick")], t("controls.padLook")],
                ...(driving
                    ? [
                          [[b(7), b(6)], t("controls.padThrottle")],
                          [[b(0)], t(`controls.${mode}.handbrake`)]
                      ]
                    : []),
                ...(mode === "helicopter"
                    ? [
                          [[b(7), b(0)], t("controls.helicopter.up")],
                          [[b(6), b(1)], t("controls.helicopter.down")],
                          [[b(10)], t("controls.helicopter.turbo")]
                      ]
                    : []),
                ...(mode === "person"
                    ? [
                          [[b(6)], t("controls.padAim")],
                          [[b(7)], t("controls.padFire")],
                          [[b(2)], t("controls.padReload")],
                          [[t("controls.dpadSides")], t("controls.padWeapon")],
                          [[b(0)], t("controls.padJump")],
                          [[b(1)], t("controls.person.crouch")],
                          [[b(10), b(1)], t("controls.person.slide")],
                          [[b(10)], t("controls.person.sprint")]
                      ]
                    : []),
                ...(mode === "car"
                    ? [
                          [[b(2)], t("controls.car.horn")],
                          [[t("controls.dpadSides")], t("controls.car.signal")],
                          [[b(10)], t("controls.car.hazard")]
                      ]
                    : []),
                [[b(3)], t("controls.padUse")],
                [[b(4), b(5)], t("controls.padCamera")],
                [["↑", "↓"], t("controls.padZoom")],
                [[b(8)], t("controls.padInventory")],
                [[b(12)], t("controls.padMap")],
                [[b(9)], t("controls.padMenu")],
                ...(pad && !gamepadControls.standard ? [[["?"], t("controls.padUnmapped")]] : [])
            ]
        };
        return pad ? [gamepad, ...keyboard] : [...keyboard, gamepad];
    }
    // Top speeds in mph (controllers.js caps them at 8.2, 36, 19 & 52 m/s, the helicopter 83 with turbo): full scale of the
    // speed meter
    const topSpeedMph = { person: 18, car: 81, cyclist: 43, helicopter: 186 };

    function renderControlHints(mode) {
        if (!elControlsHint) return;
        const items = modeHints(mode).map(([keys, action]) => {
            const item = document.createElement("span");
            item.className = "hint";
            for (const key of keys) {
                const kbd = document.createElement("kbd");
                kbd.textContent = key;
                item.appendChild(kbd);
            }
            const label = document.createElement("span");
            label.className = "hint-label";
            label.textContent = action;
            item.appendChild(label);
            return item;
        });
        elControlsHint.replaceChildren(...items);
    }

    // The HUD, the touch buttons and the camera follow whatever the player is in now
    let shownMode = null;
    function showMode() {
        const mode = controllerManager.activeMode;
        shownMode = mode;
        touchControls.setMode(mode);
        gamepadControls.reset();
        document.body.dataset.mode = mode;
        if (elMode) elMode.textContent = t(`player.${mode}`);
        renderControlHints(mode);
        gameMenu?.refresh();

        // If currently on a static scenic camera, switch to 3rd-Person Chase so user sees their selected character/vehicle
        const currentCam = cameraSystem.getActivePreset();
        if (currentCam.category !== "follow") {
            selectCamera("chase", false);
        }
    }

    const refusedVehicle = (action) => {
        if (action?.blocked) vehiclePrompt.refuse(action.blocked);
    };
    function useVehicle() {
        if (director?.dropping) return;
        refusedVehicle(interact(controllerManager));
    }
    const vehiclePrompt = new VehiclePrompt(() => {
        useVehicle();
        cameraSystem.requestLock();
    });

    function selectCamera(camId, snap = false) {
        cameraSystem.setCameraPreset(camId, snap);
        cameraButtons.forEach((btn) => {
            btn.classList.toggle("active", btn.getAttribute("data-camera") === camId);
        });
        if (elCamera) elCamera.textContent = t(`cameras.${cameraSystem.activePresetId}`);
    }

    // Steps through cameraSystem.presets (V / Shift+V, and the arrows either side of the camera name)
    function cycleCamera(step) {
        const n = cameraSystem.presets.length;
        const idx = cameraSystem.presets.findIndex((p) => p.id === cameraSystem.activePresetId);
        selectCamera(cameraSystem.presets[(idx + step + n) % n].id, true);
    }

    function selectTime(timeId) {
        lightingSystem.applyPreset(timeId);
        colorGrade.applyPreset(lightingSystem.activePresetId);
        timeButtons.forEach((btn) => {
            btn.classList.toggle("active", btn.getAttribute("data-time") === timeId);
        });
    }

    // Popovers (native [popover]: light dismiss & Esc for free) open against the control that toggles them: data-anchor
    // names the element they sit above / below, data-align the one whose right edge they line up with
    const popovers = document.querySelectorAll(".popover[popover]");
    const supportsPopover = typeof HTMLElement.prototype.togglePopover === "function";
    function closePopovers() {
        if (!supportsPopover) return;
        popovers.forEach((pop) => {
            if (pop.matches(":popover-open")) pop.hidePopover();
        });
    }
    popovers.forEach((pop) => {
        const invoker = document.querySelector(`[popovertarget="${pop.id}"]`);
        pop.addEventListener("beforetoggle", (e) => {
            const open = e.newState === "open";
            if (invoker) invoker.classList.toggle("is-open", open);
            if (!open) return;
            const anchor = document.getElementById(pop.dataset.anchor) || invoker;
            const align = document.getElementById(pop.dataset.align) || invoker;
            if (!anchor || !align) return;
            const r = anchor.getBoundingClientRect();
            const spaceAbove = Math.max(0, r.top - 20);
            const spaceBelow = Math.max(0, window.innerHeight - r.bottom - 20);
            let above = pop.dataset.side === "above";
            // The camera control moves to the top on touch screens; open toward the available space.
            if ((above ? spaceAbove : spaceBelow) < 160) above = spaceAbove > spaceBelow;
            pop.style.right = `${Math.max(8, window.innerWidth - align.getBoundingClientRect().right)}px`;
            if (above) {
                pop.style.top = "auto";
                pop.style.bottom = `${window.innerHeight - r.top + 8}px`;
                pop.style.maxHeight = `${spaceAbove}px`;
            } else {
                pop.style.bottom = "auto";
                pop.style.top = `${r.bottom + 8}px`;
                pop.style.maxHeight = `${spaceBelow}px`;
            }
        });
    });

    cameraButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
            selectCamera(btn.getAttribute("data-camera"), true);
            closePopovers();
        });
    });

    const camPrevBtn = document.getElementById("cam-prev");
    const camNextBtn = document.getElementById("cam-next");
    if (camPrevBtn) camPrevBtn.addEventListener("click", () => cycleCamera(-1));
    if (camNextBtn) camNextBtn.addEventListener("click", () => cycleCamera(1));

    timeButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
            selectTime(btn.getAttribute("data-time"));
        });
    });

    // Graphics quality: the chosen level is saved for this device and the city restarts at it (every shader depends on
    // it). Auto shows the level it picked.
    const qualityButtons = document.querySelectorAll("[data-quality]");
    function renderQualityNames() {
        const text =
            qualitySetting === "auto"
                ? t("quality.autoPicked", { level: t(`quality.${quality}`) })
                : t("quality.autoHint");
        for (const el of document.querySelectorAll(".quality-auto-sub")) el.textContent = text;
    }
    qualityButtons.forEach((btn) => {
        const value = btn.getAttribute("data-quality");
        btn.classList.toggle("active", value === qualitySetting);
        btn.setAttribute("aria-pressed", String(value === qualitySetting));
        btn.addEventListener("click", () => {
            closePopovers();
            if (value === qualitySetting) return;
            saveQualitySetting(value);
            savePlayerState();
            // In the address as well as in storage, which a sandboxed page has none of: the restart must not silently
            // come back at the quality it left
            const url = new URL(location.href);
            url.searchParams.set("quality", value);
            url.searchParams.set("resume", playerState());
            location.replace(url.href);
        });
    });

    // A mouse click mustn't leave the focus on a HUD button, or Space (jump / ascend) and Enter would press it again
    document.addEventListener("click", (e) => {
        const btn = e.target instanceof Element ? e.target.closest("button") : null;
        if (btn && e.detail > 0) btn.blur();
    });

    // Where you are: the place's name over its street corner, drawn as a pair of NYC street-name signs
    const roadNames = new Set(ROADS.map((r) => r.name));
    const placeNames = new Set(NYC_LANDMARKS.map((l) => l.name));
    let locationText = "";
    function renderLocation(label) {
        if (!elLocation || label === locationText) return;
        locationText = label;
        let place = "";
        let streets = label;
        const split = label.indexOf(" · ");
        if (split >= 0) {
            place = label.slice(0, split);
            streets = label.slice(split + 3);
        } else if (placeNames.has(label) || (!label.includes(" & ") && !roadNames.has(label))) {
            place = label;
            streets = "";
        }
        const nodes = [];
        if (place) {
            const el = document.createElement("div");
            el.className = "location-place";
            el.textContent = place;
            nodes.push(el);
        }
        if (streets) {
            const row = document.createElement("div");
            row.className = "location-signs";
            if (streets.startsWith("near ")) {
                streets = streets.slice(5);
                const near = document.createElement("span");
                near.className = "location-near";
                near.textContent = t("location.near");
                row.appendChild(near);
            }
            for (const name of streets.split(" & ")) {
                const sign = document.createElement("span");
                sign.className = "street-sign";
                sign.textContent = name;
                row.appendChild(sign);
            }
            nodes.push(row);
        }
        elLocation.replaceChildren(...nodes);
    }

    const mapSystem = new NYCMapSystem({
        controllerManager,
        cameraSystem,
        trafficSystem,
        remotePlayers,
        markers: () => shooter.mapMarkers(),
        allBlocks: cityBlocks.allBlocks,
        onToggle: (open) => {
            controllerManager.resetInput();
            touchControls.setEnabled(!open);
            gamepadControls.setEnabled(!open);
            if (open) renderMapHint();
            else cameraSystem.requestLock();
            cameraSystem.syncCursor();
        }
    });

    const openMapBtn = document.getElementById("btn-open-map");
    if (openMapBtn) openMapBtn.addEventListener("click", () => mapSystem.toggleFullMap(true));

    if (hudToggleBtn) {
        hudToggleBtn.addEventListener("click", () => {
            document.body.classList.toggle("hud-minimized");
            const isMin = document.body.classList.contains("hud-minimized");
            renderHudToggle();
            if (isMin) closePopovers();
        });
    }
    function renderHudToggle() {
        if (!hudToggleBtn) return;
        const isMin = document.body.classList.contains("hud-minimized");
        hudToggleBtn.setAttribute("aria-pressed", String(isMin));
        const label = t(isMin ? "toolbar.showHud" : "toolbar.hideHud");
        hudToggleBtn.setAttribute("aria-label", label);
        hudToggleBtn.title = `${label} [H]`;
    }
    function renderMapHint() {
        const mapHint = document.getElementById("fullmap-hover-info");
        if (mapHint)
            mapHint.textContent = t(touchControls.available ? "map.touchHint" : "map.hint");
    }

    // Esc (or the menu button, or Start on a gamepad) pauses the game behind its menu (game-menu.js)
    let paused = false;
    let playing = false; // the city is on screen: no menu over the loading screen
    gameMenu = new GameMenu({
        audio: audioSystem,
        wardrobe,
        mode: () => controllerManager.activeMode,
        controls: controlSections,
        quality: () =>
            qualitySetting === "auto"
                ? `${t("quality.auto")} · ${t(`quality.${quality}`)}`
                : t(`quality.${qualitySetting}`),
        blocked: () =>
            !playing ||
            startScreen?.isOpen ||
            lobby?.isOpen ||
            mapSystem.isFullMapOpen ||
            (supportsPopover && document.querySelector(".popover:popover-open") !== null),
        onOpenChange: setPaused,
        freeMouse: () => cameraSystem.freeMouse(),
        look: {
            get: () => cameraSystem.lookSensitivity,
            set: (value) => cameraSystem.setLookSensitivity(value),
            inverted: () => cameraSystem.invertY,
            setInverted: (value) => cameraSystem.setInvertY(value)
        }
    });
    gameMenu.hudLayout = createHudLayout();
    const inventory = new InventoryScreen({
        shooter,
        onOpenChange: setPaused,
        blocked: () => !playing || gameMenu.isOpen || startScreen?.isOpen || lobby?.isOpen || mapSystem.isFullMapOpen
    });
    shooter.combatHud.bag.addEventListener("click", () => inventory.open());
    gamepadControls.callbacks.inventory = inventory;
    gamepadControls.callbacks.menu = gameMenu;
    // The menu and the start screen both hold the city still while they are open
    function setPaused(open) {
        paused = open;
        if (open) closePopovers();
        controllerManager.resetInput();
        touchControls.setEnabled(!open);
        gamepadControls.reset();
        audioSystem.setPaused(open);
        // A frame that ran before the pause must not count the menu's time as one long step
        lastTime = performance.now();
        // Resume and Play are clicks, so the mouse goes straight back to looking around
        if (open) cameraSystem.releaseLock();
        else cameraSystem.requestLock();
        cameraSystem.syncCursor();
    }
    // Esc under the pointer lock is the browser's: losing the lock is what pauses the game
    cameraSystem.onLockLost = () => gameMenu.openFromLockLoss();
    // The mouse is captured for on-foot look only while nothing else on screen needs the pointer
    cameraSystem.lockAllowed = () =>
        playing && !paused && !inventory.isOpen && !startScreen?.isOpen && !lobby?.isOpen && !mapSystem.isFullMapOpen;
    // Before anything moves, the reader picks how they play (start-screen.js); it opens once the city is on screen
    // A phone paired from the start screen is one more gamepad (phone-pad.js)
    const phonePad = new PhonePad();
    gamepadControls.phone = () => phonePad.read();
    gamepadControls.remote = tvRemote;
    tvRemote.name = () => t("start.tvRemote");
    tvRemote.context = () => ({
        menu: Boolean(startScreen?.isOpen || lobby?.isOpen || gameMenu.isOpen || inventory.isOpen),
        mode: controllerManager.activeMode,
        use: canUse()
    });
    // What the remote's OK does: get in while something is in reach, out once the vehicle stands still
    function canUse() {
        const action = interaction(controllerManager);
        if (action?.type !== "exit") return Boolean(action);
        return !action.blocked && Math.abs(controllerManager.getActiveEntity().speed) < 0.5;
    }
    // Back: out of the map, one page back in a menu, or the menu itself. False on the first start screen: leave
    tvRemote.onSystemKey = (key) => {
        // Nothing is behind the match screen: Back stays on it
        if (lobby?.isOpen) return true;
        if (startScreen?.isOpen) {
            if (startScreen.view === "main") return false;
            startScreen.goBack();
        } else if (mapSystem.isFullMapOpen) mapSystem.toggleFullMap(false);
        else if (inventory.isOpen) inventory.close();
        else if (gameMenu.isOpen) {
            if (key === "back") gameMenu.goBack();
            else gameMenu.close();
        } else if (playing) gameMenu.open();
        else return false;
        return true;
    };
    // Weapons answer the same pad as everything else, the phone included
    shooter.pad = () => gamepadControls.readButtons();
    touchControls.onShoot = (action, down) => shooter.touch(action, down);
    gameMenu.pads = {
        status: () =>
            phonePad.connected ? t("start.phoneName") : gamepadControls.connected ? gamepadControls.padName : t("menu.none"),
        pair: () => {
            gameMenu.close();
            startScreen.open();
            startScreen.show("phone");
        }
    };
    phonePad.onChange(() => {
        if (gameMenu.isOpen) gameMenu.refresh();
    });
    startScreen = new StartScreen({
        t,
        onLocaleChange,
        storageKey: "nyc-input",
        gamepad: () => gamepadControls,
        phone: phonePad,
        rooms: { state: roomsState, open: openRooms, onChange: onRoomsChange },
        onOpenChange: (open) => {
            // The first time the way to play is chosen, and any time no match has been started, the match is picked next
            if (!open && !matchChosen) {
                lobby.open();
                return;
            }
            setPaused(open);
        },
        // On a TV there is no keyboard to pick with: the QR is the first thing shown
        firstView: () => (onTv() ? "phone" : "main"),
        onChoose: (choice) => {
            // A phone plays as a gamepad does: the page's touch controls step aside for it
            document.body.dataset.input = choice === "phone" ? "gamepad" : choice;
        }
    });
    let matchChosen = false;
    lobby = new MatchLobby({
        stage: (dialog) => new LobbyScene(dialog, quality),
        onReady: (on) => sharedWorld?.ready(on),
        look: wardrobe,
        onStart: (settings) => {
            matchChosen = true;
            // With others, the match is the one the host runs
            if (sharedWorld?.follower) return;
            director.start(settings);
            shareMatch(settings);
        },
        onOpenChange: setPaused
    });
    lobby.follow(matchSession());
    onMatchSession((session) => lobby.follow(session));
    gameMenu.lobby = lobby;
    sharedWorld = new SharedWorld({
        shooter,
        controller: controllerManager,
        director,
        self: sessionSelf,
        look: playerLook,
        lead: () => matchSession().lead,
        send: shareEvent,
        layout: () => sharedLayout.map((s) => ({ ...s })),
        restore: () => controllerManager.fleet.setSpots(soloSpots.map((s) => ({ ...s }))),
        closeLobby: () => {
            matchChosen = true;
            if (lobby.dismiss()) setPaused(false);
        }
    });
    director.riders = () => (sharedWorld.active ? sharedWorld.riders() : 0);
    mapSystem.flight = () => director.flight();
    onPlayers((players) => sharedWorld.onPlayers(players));
    onWorldEvent((from, host, event) => sharedWorld.onEvent(from, host, event));
    shooter.onMatchEnd = (result) => {
        gameMenu.close();
        lobby.open(result);
    };
    // A gamepad drives whichever of the two screens is up
    const front = () => (lobby.isOpen ? lobby : startScreen);
    gamepadControls.callbacks.startScreen = {
        get isOpen() {
            return lobby.isOpen || startScreen.isOpen;
        },
        move: (step) => front().move(step),
        activate: () => front().activate(),
        adjust: (step) => front().adjust(step),
        goBack: () => front().goBack(),
        close: () => front().close()
    };

    // Text drawn by code follows the reader's language too (the page's own text is translated by i18n.js)
    function renderTexts() {
        updateSoundButton();
        renderHudToggle();
        renderMapHint();
        renderQualityNames();
        touchControls.setMode(controllerManager.activeMode);
        if (elMode) elMode.textContent = t(`player.${controllerManager.activeMode}`);
        renderControlHints(controllerManager.activeMode);
        if (elCamera) elCamera.textContent = t(`cameras.${cameraSystem.activePresetId}`);
        locationText = "";
        gameMenu.refresh();
    }
    onLocaleChange(renderTexts);

    // Global keyboard shortcuts for vehicles, cameras (V / 5-0), and HUD (H)
    window.addEventListener("keydown", (e) => {
        if (isTypingInField(e) || paused) return;
        const code = canonical(e.code);
        switch (code) {
            case "KeyT":
                if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && sharedWorld?.active)
                    sharedWorld.switchSeat();
                break;
            case "Digit6":
                selectCamera("action", true);
                break;
            case "Digit7":
                selectCamera("pov", true);
                break;
            case "Digit8":
                selectCamera("fifthAve", true);
                break;
            case "Digit9":
                selectCamera("timesSquare", true);
                break;
            case "Digit0":
                selectCamera("chryslerGCT", true);
                break;
            case "KeyV":
                cycleCamera(e.shiftKey ? -1 : 1);
                break;
            case "KeyH":
                if (hudToggleBtn) hudToggleBtn.click();
                break;
            case "KeyN":
                if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey)
                    audioSystem.setEnabled(!audioSystem.enabled);
                break;
            case "KeyF":
            case "KeyE":
                if (director.dropping) break;
                handleInteractKey(code, e, controllerManager, mapSystem.isFullMapOpen, refusedVehicle);
                break;
            case "KeyZ":
            case "KeyC":
                if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey)
                    controllerManager.signalTurn(code === "KeyZ" ? 1 : -1);
                break;
            case "KeyX":
                if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey)
                    controllerManager.toggleHazard();
                break;
            case "KeyB":
                if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !mapSystem.isFullMapOpen)
                    audioSystem.honk(controllerManager.getActiveEntity());
                break;
        }
    });

    window.addEventListener("resize", () => {
        cameraSystem.onResize(window.innerWidth, window.innerHeight);
        applyScale();
        renderer.setSize(window.innerWidth, window.innerHeight);
        if (mapSystem.isFullMapOpen) {
            mapSystem.resizeFullCanvas();
            mapSystem.renderFullMap();
        }
    });

    // Initialize the UI and chase camera around the restored player, or the default taxi on a first visit.
    showMode();
    selectCamera("chase", true);
    selectTime("golden");
    renderTexts();
    await stepDone("ui");

    // The loading screen stays up while the first frame's pipelines are built (see the loop) and until the first frame
    // is on screen
    enterStage("compile");

    // 6b. Pipelines. The city draws with several hundred: each needs its node graph built on the main thread (tens of
    //     milliseconds, once per instanced mesh, since three.js keys an instanced mesh's graph by the mesh) and its GPU
    //     pipeline compiled (up to seconds under the WebGL2 fallback). None is built in advance or inside a frame:
    //     async-pipelines.js skips a draw until its pipeline exists, builds a few graphs per frame and has the GPU
    //     process compile the pipelines in parallel. The opaque pass draws nearest first, so the street around the
    //     player fills in first; the loading screen stays up until everything within FIRST_FRAME_RADIUS is drawn, and
    //     the far side of the city appears while playing.
    // Smaller on a television: the streets around the player are on screen sooner, the rest follows
    const FIRST_FRAME_RADIUS = onTv() ? 45 : 80; // metres
    // Nothing is built for the shadow maps until then (async-pipelines.js), so drawing them would only walk the city
    // twice per frame for nothing: they start with the game
    const sunShadow = lightingSystem.sunLight.shadow;
    sunShadow.autoUpdate = false;

    // Auto quality learns from how the game runs here: the frame rate over 20 s of play, once the far pipelines had
    // 10 s to compile, decides whether the next visit starts a level lower (quality.js)
    function measureAutoQuality() {
        setTimeout(() => {
            let frames = 0;
            let hiddenMeanwhile = false;
            const started = performance.now();
            const onHide = () => {
                hiddenMeanwhile = true;
            };
            document.addEventListener("visibilitychange", onHide);
            const count = () => {
                frames++;
                if (performance.now() - started < 20000) {
                    requestAnimationFrame(count);
                    return;
                }
                document.removeEventListener("visibilitychange", onHide);
                if (!hiddenMeanwhile)
                    learnAutoQuality(quality, (frames * 1000) / (performance.now() - started));
            };
            requestAnimationFrame(count);
        }, 10000);
    }

    // 6. Animation Loop
    let lastTime = performance.now();
    let elapsed = 0;
    let hudTimer = 0;
    let nextPlayerSave = 0;
    let warmedUp = false; // see the first frame below
    const STALL_MS = 4000;
    let lastBuiltNear = -1;
    let lastProgressAt = performance.now();

    // The player's vehicle and the traffic close by, for what they knock about
    const movers = [];
    function vehiclesNear(entity) {
        movers.length = 0;
        const mode = controllerManager.activeMode;
        const { x, z } = entity.position;
        if (mode === "car" || mode === "cyclist") {
            movers.push({ x, z, heading: entity.heading, speed: entity.speed, ...(mode === "car" ? { halfWidth: 0.86, halfLength: 2.18 } : { halfWidth: 0.35, halfLength: 0.85 }) });
        }
        for (const list of director.quiet ? [] : [trafficSystem.cars, trafficSystem.buses]) {
            for (const v of list) {
                if (Math.abs(v.x - x) > 60 || Math.abs(v.z - z) > 60 || !(v.speed > 0.5)) continue;
                movers.push({ x: v.x, z: v.z, heading: Math.atan2(v.tx, v.tz), speed: v.speed, halfWidth: v.halfWidth, halfLength: v.half });
            }
        }
        return movers;
    }

    function simulate(dt, now) {
        elapsed += dt;
        // Under the bus or a parachute the director moves the player
        if (!director.dropping) {
            controllerManager.update(
                dt,
                elapsed,
                cameraSystem.initialized ? cameraSystem.currentPos : null
            );
        }
        sharedWorld?.update();
        if (controllerManager.activeMode !== shownMode) showMode();
        vehiclePrompt.update(dt, director.dropping ? null : interaction(controllerManager));
        cameraSystem.update(dt, elapsed);
        streetDetails.signalClock.value = elapsed;
        if (!director.quiet) {
            trafficSystem.update(
                dt,
                elapsed,
                cameraSystem.currentPos,
                controllerManager.getActiveEntity(),
                controllerManager.activeMode,
                cameraSystem.camera
            );
            highwayTraffic.update(
                dt,
                cameraSystem.camera,
                controllerManager.getActiveEntity(),
                controllerManager.activeMode
            );
        }
        if (!document.hidden && now >= nextPlayerSave) {
            savePlayerState();
            nextPlayerSave = now + 5000;
        }
        const inCity = !director.arena;
        if (inCity) {
            if (boroughs.update) boroughs.update(elapsed); // Roosevelt Island Tramway cabins
            cityBlocks.update(cameraSystem.currentPos.x, cameraSystem.currentPos.z);
            if (cityBlocks.updateLights) cityBlocks.updateLights(cameraSystem.camera);
            if (streetDetails.update) streetDetails.update(cameraSystem.camera);
        }
        lightingSystem.update(cameraSystem.currentPos);
        mapSystem.update();
        audioSystem.update(
            dt,
            elapsed,
            cameraSystem.camera,
            lightingSystem.activePresetId === "midnight"
        );
        if (inCity) updateSceneCulling(cameraSystem.camera.position);
        // Traffic collisions can move the player after controller updates; finalize moving hierarchies here.
        for (const root of dynamicRoots) root.updateMatrixWorld();
        remotePlayers.update(dt, cameraSystem.camera);
        if (inCity) looseProps?.update(dt, vehiclesNear(controllerManager.getActiveEntity()), (x, z) => shooter.blocked(x, z));
        shooter.update(dt);
        director.update(dt);
        // Under a drop the director draws this player; otherwise the accessories follow whatever the rig was posed as
        if (!director.dropping) {
            const person = controllerManager.entities.person;
            dressSelf();
            selfAvatar.ground(dt);
            selfAvatar.sync(Boolean(person?.crowd?.lods.some((l) => l.count > 0)));
        } else dressSelf();
        if (director.quiet) return;
        const onFoot = controllerManager.activeMode === "person" && shooter.deadUntil <= shooter.time;
        const blows = trafficSystem.brawlAt(onFoot ? shooter.brawlTarget : null);
        for (const shot of blows.shots) shooter.remoteShot({ weapon: "pistol", ...shot });
        if (blows.damage) shooter.hurtPlayer(blows.damage, blows.shots[0]?.from);
        const threat = shooter.threat();
        if (threat) for (const at of trafficSystem.alarm(threat)) shooter.scream(at);
    }

    if (graphicsLost) return;
    // The first simulated step draws the radar (its layers built here between slices) and places the whole crowd and all
    // the traffic around the player at once: it runs in a task of its own here instead of inside the first frame, which
    // also builds pipelines
    await mapSystem.prepare();
    await yieldToHost();
    simulate(1 / 60, performance.now());
    await yieldToHost();
    if (graphicsLost) return;
    renderer.setAnimationLoop((now) => {
        pipelineGate.beginFrame();
        const rawDt = (now - lastTime) * 0.001;
        lastTime = now;
        const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

        // Update 3rd-person controllers, camera, signals, traffic & vehicle collisions, building LODs, and dynamic shadow focus.
        // Behind the menu the city holds still: only the gamepad (which drives the menu) is read, and the frame is drawn.
        gamepadControls.update(dt);
        // A world shared with others goes on behind the menu: the host's is everybody's
        if (!paused || sharedWorld?.active) simulate(dt, now);
        // The camera holds still behind a menu, the mouse must still be given back
        cameraSystem.watchPointer();
        // Behind the menu too: somebody who opens it right after joining is standing there, not gone
        // A passenger is drawn by the others sitting or hanging out where their seat is
        const seat = sharedWorld?.active ? sharedWorld.seat() : null;
        if (seat) shareState(now, { position: seat, heading: controllerManager.viewYaw ?? 0, speed: 0 }, "person", controllerManager.aiming);
        else shareState(now, controllerManager.getActiveEntity(), controllerManager.activeMode, controllerManager.aiming);

        // Render frame via TSL RenderPipeline (SSR + Bloom)
        viewPosition.copy(cameraSystem.camera.position);
        colorGrade.update(cameraSystem.camera, lightingSystem.sunLight.position, rawDt);
        pipelineGate.setNearRadius(warmedUp ? 0 : FIRST_FRAME_RADIUS);
        // On the match screen its own scene is drawn instead of the city (engine/shooter/ui/lobby-scene.js)
        if (warmedUp && lobby?.isOpen && lobby.scene) {
            const party = sharedWorld?.party(t("lobby.you")) ?? [{ id: "me", name: t("lobby.you") }];
            const dressed = party.map((member, i) => ({ ...member, look: i === 0 ? playerLook() : sharedWorld?.wear(member.id)?.look }));
            lobby.scene.update(dt, dressed, window.innerWidth, window.innerHeight);
            lobby.scene.render(renderer);
        } else renderPipeline.render();
        // A pipeline that never turns up (a driver that fails it without an error) must not hold the loading screen: no
        // progress for STALL_MS and the game starts with what it has
        if (pipelineGate.stats.builtNear !== lastBuiltNear) {
            lastBuiltNear = pipelineGate.stats.builtNear;
            lastProgressAt = now;
        }
        if (!warmedUp && pipelineGate.stats.waitingNear > 0 && now - lastProgressAt < STALL_MS) {
            // The loading screen stays up while the pipelines of the view around the player are created between frames;
            // the bar shows how many of those it has (the count of the ones still missing only grows while it is found)
            const { builtNear, waitingNear } = pipelineGate.stats;
            reportProgress("compile", builtNear / (builtNear + waitingNear));
        } else if (!warmedUp) {
            warmedUp = true;
            markInit("firstFrame");
            // The rest of the city's pipelines are built at the playing pace from here: the frames until the loading
            // screen goes are no longer than the ones after it
            pipelineGate.setBudget(PLAYING_BUILD_BUDGET);
            // The loading screen stays up until the GPU has got through the first frame (and the pipelines it compiled),
            // i.e. until the city is actually on screen; the rest of the city's pipelines compile after that
            const device = renderer.backend.device;
            Promise.resolve(device && device.queue.onSubmittedWorkDone())
                .catch(() => {})
                .then(() => {
                    markInit("gpu");
                    console.log(
                        `[init] ${initTimings.join(", ")}; first frame waited on ${pipelineGate.stats.built} pipelines (${pipelineGate.stats.failed} failed)`
                    );
                    initTimings = null;
                    hideLoadingScreen();
                    playing = true;
                    startScreen.openAtStart();
                    cameraSystem.syncCursor();
                    sunShadow.autoUpdate = true;
                    audioSystem.ready = true;
                    reportReady();
                    if (qualitySetting === "auto") measureAutoQuality();
                });
        }

        // The HUD's readouts are redrawn every 250 ms of wall time
        hudTimer += Math.max(0, rawDt);
        if (hudTimer >= 0.25) {
            hudTimer = 0;

            const activeEnt = controllerManager.getActiveEntity();
            const mode = controllerManager.activeMode;
            const mph = Math.round(Math.abs(activeEnt.speed) * 2.237);
            const altFt = Math.max(0, Math.round(activeEnt.position.y * 3.281));

            // A readout with no number shows "-", never "NaN"
            if (elSpeed) elSpeed.textContent = hudReadout(mph);
            if (elSpeedMeter)
                elSpeedMeter.style.transform = `scaleX(${Number.isFinite(mph) ? Math.min(1, mph / (topSpeedMph[mode] || 80)) : 0})`;
            if (elAltitude) elAltitude.textContent = hudReadout(altFt, formatNumber);
            // The street corner of the player on the follow cameras, of the camera itself on the scenic ones
            const where =
                cameraSystem.getActivePreset().category === "follow"
                    ? activeEnt.position
                    : cameraSystem.currentPos;
            renderLocation(getLocationLabel(where.x, where.z));
        }
    });
}

initApp().catch((e) => {
    reportFailure("error");
    showFailure("error");
    console.error(e);
});
