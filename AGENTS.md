# AGENTS.md — Canyon Ride

Guidance for coding agents navigating, modifying, and verifying **Canyon Ride** (procedural 3D canyon dirt-bike & hang-glider game built with Three.js `0.187`, TypeScript `5.8`, and Vite `6`).

---

## 1. Commands & Verification

```bash
npm install          # Install dependencies (three, vite, typescript)
npm run dev          # Start Vite dev server (enables DEV-only URL hooks like ?shot=, ?startS=)
npm run build        # Mandatory gate: `tsc --noEmit && vite build`
npm run preview      # Preview production dist/ bundle
npm test             # Headless invariant tests (tests/*.test.ts via esbuild + node --test)
```

- **`npm test`** runs every `tests/*.test.ts` headless (each bundled by esbuild, run with `node --test`; physics, layout, touch line hold, tilt maths, shot dice, the worker's terrain payload). There is no browser test suite. Always run `npm run build` after changes to verify strict TypeScript (`strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`) and bundle integrity (including Web Workers).
- **Runtime & visual verification:** Use `npm run dev` with the built-in URL query parameters, `window.__CANYON_RIDE__` telemetry API, `F8` Free-Fly camera, and `F9`/`` ` `` Debug Snapshot modal (see Section 6).
- **Deployment:** `.github/workflows/deploy.yml` runs `npm ci && npm run build` and publishes `dist/` to GitHub Pages (`vite.config.ts` uses `base: './'`). The build also writes `dist/sw.js`; the service worker, the install prompt and the refresh-rolls-a-new-seed rule exist only in production builds, so check them with `npm run build && npm run preview`, not `npm run dev`.

---

## 2. High-Level Architecture

`src/main.ts` (`CanyonRideApp`) is the single top-level orchestrator owning the WebGLRenderer, game loop, world lifecycle, loading progress, URL/localStorage state, and UI bindings.

### Game Modes (`Route` in `src/world/CanyonTheme.ts`)
- **`descent`** (default): Rim-to-river linear run (`START_ELEVATION = 535` → `FINISH_ELEVATION = 10`).
- **`climb`**: Reversed uphill linear run.
- **`circuit`**: Closed multi-tier loop (`3 LAPS` race or `HOT LAP ∞` endless) across 5 archetypes (`stacked_gorge`, `figure_eight`, `mesa_ring`, `corkscrew_mine`, `stunt_bowl`) with Lap 2 rockfall & Lap 3 bridge-collapse mutations.
- **`glider`**: Solo free-3D hang-glider flight through rings and thermal updrafts (`GliderPhysics` + `HangGlider` + `GliderCourse`).
- **Local Split-Screen (`playerCount` 2–4)**: Supported for bike routes only (disables glider). Each player has its own `DirtBike`, `BikePhysics`, `TrickSystem`, `PistolCombat`, `CameraRig`, `AutoAim`, and `PlayerInputView`. Rendered via `SplitScreenRenderer` (bypasses `PostProcessing`).

### End-to-End World Build Pipeline
1. **Theme & Strata:** `createCanyonTheme(seed, customOptions)` (`CanyonTheme.ts`) resolves biome, time of day, weather, terrain profile, and rock formations; `createStrataColumn()` (`StrataProfile.ts`, three.js-free) generates the CPU geometry LUTs; the GPU colour texture `uStrataLUT` is built later, on the main thread only, once the path's `strataMaxY` exists (`createStrataTexture`, `StrataTexture.ts`, step 3).
2. **Off-Thread Terrain Sculpt:** `CanyonTerrainWorker.ts` runs `computeCanyonTerrainPayload()` (`CanyonTerrainKernel.ts`) + 1-bounce `createBounceBaker()` (`BounceLight.ts`) off-thread, producing per-chunk geometry buffers, a DEM heightfield, and the RGBA16F macro lighting probe grid (`uMacroLightTex`), transferred zero-copy to the main thread.
3. **Main-Thread Path & Assembly:** Main thread deterministically builds the exact same `CanyonPath` (calling `planRun()` in `RunLayout.ts` for linear runs or `buildCircuitPath()` in `CircuitBuilder.ts` for circuits), bakes `TrailRelief` and lazy `SafeLine`, then runs `assembleCanyonWorldFromPayloadAsync()` (`CanyonGenerator.ts`).
4. **World Dressing & Systems:** `SectionLandmarks.ts` (tunnels, Moria hall, waterfalls, trestles, bandit camps, thermal vents, quarry barricades, 3D stunts), `BridgeBuilder.ts`, `RiverMesh.ts`, `PropInstancer.ts` (rocks, flora, hazards, signs, biome formations/trees), `CanyonAtmosphere.ts`, `WorldObstacleIndex` (`WorldObstacles.ts`), `EncounterManager.ts`, `BigMoments.ts`, `GhostRider.ts`, and `GliderCourse.ts` (glider only).

### Frame Loop (`CanyonRideApp.loop` in `src/main.ts`)
- Fixed-timestep **120 Hz** physics (`fixedStep = 1 / 120`) with sub-frame render interpolation (`capturePrevState` / `updateRenderInterpolation`) to eliminate stutter.
- Runs begun from START / replay buttons hold a 3-2-1-GO countdown (`startPlaying(true)`, `stepStartHold`): the step runs with a near-zero dt and `runTime` restored, so physics, records and ghosts begin at GO. Backspace restarts, resumes, `?shot=`, `?startS=` and `__CANYON_RIDE__.startRun()` skip it.
- `stepPlaying` dispatches to `stepMultiPlayerPlaying` (split-screen), `stepGliderPlaying` (glider), or solo bike update.
- Rendering: desktop 1P uses `PostProcessing` (`EffectComposer` with 4× MSAA HalfFloat scene target); split-screen uses `SplitScreenRenderer`; mobile (`IS_MOBILE_LITE`), software WebGL, or sustained `<10 fps` (`adaptiveFastMode`, paced by `FastModeFallback.ts`; one-way until reload, the graphics panel shows PERF MODE) fall back to direct rendering.

---

## 3. Navigation Guide: Where to Go to Change X

| Goal / Area | Primary Files | Notes & Key Symbols |
| :--- | :--- | :--- |
| **App wiring, URL params, modes, loop** | `src/main.ts`, `index.html`, `src/style.css` | `CanyonRideApp`, `loadSeedWorld`, `stepPlaying`, `exposeTelemetry` |
| **Bike speed, drift, grip, suspension, collisions** | `src/entities/BikePhysics.ts`, `src/entities/TyreGrip.ts` | Top tuning constants at lines 50–73 of `BikePhysics.ts` (`MAX_SPEED`, `MAX_OVERDRIVE_SPEED`, `SHOULDER_*`, `COYOTE_TIME`) & `SURFACES` / `HANDS_OFF` / `STEERING_IN` / `BRAKE_SLIDE` in `TyreGrip.ts` |
| **Gold nugget pickups** | `src/world/Pickups.ts` (three.js-free placement + per-player `NuggetCollector`), `src/world/GoldNuggets.ts` (one `InstancedMesh`) | Own salted `SeededRandom`, never `path.rng`: no worker, world-key or `LAYOUT_VERSION` change; `nuggetGoal` is a bonus goal outside the medal count; `tests/pickups.test.ts` |
| **Tricks, auto-tricks, scoring, combos** | `src/entities/TrickSystem.ts`, `src/core/Goals.ts` | `planAutoTrick`, `evaluateLanding`, `FLIP_SPEED`, `SPIN_SPEED`, `tallyCallout` |
| **Bike & rider 3D model, liveries, roost FX** | `src/entities/DirtBike.ts`, `src/entities/RoostFX.ts`, `src/entities/ModelGeometry.ts`, `src/entities/EntityMaterials.ts` | `PLAYER_BIKE_LIVERIES`, `createOutlaw`, `bakeJoint`, `createEntitySurfaceMaterial` |
| **Glider flight physics, wing model, rings/thermals** | `src/entities/GliderPhysics.ts`, `src/entities/HangGlider.ts`, `src/world/GliderCourse.ts` | Aerodynamics constants at top of `GliderPhysics.ts`; rings & thermal columns in `GliderCourse.ts`; ring kinds `sky/river/under_bridge/boost/slalom/finish` (a 5-gate slalom ribbon counts as one ring in `totalRings`); changing the glider layout or the walls it flies past (hero cliffs) means bumping the `.g3` suffix in `recordKey`; the HUD's next-ring arrow is `ringArrow` in `src/ui/RingBearing.ts` (off screen or 260 m+ away) |
| **Pistol shooting, auto-aim, bandits, barrels** | `src/entities/PistolCombat.ts`, `src/entities/AutoAim.ts`, `src/entities/HitDice.ts`, `src/entities/EncounterManager.ts`, `src/entities/BarrelExplosionFX.ts` | Magnetism cone, LOS via `WorldObstacleIndex`, chain blasts, `addExternalTarget`; `HitDice` (d20 + modifiers vs `TARGET_DEFENCE`) settles auto-aimed shots; bandit archetypes (rifle / sniper / shotgun) come from `BanditVariants.ts`, picked by seed hash, never `this.rng`; `ShootableTarget.priority` overrides AutoAim's per-kind rank (thrown dynamite 0.9); some aerial plates become clay pigeons (`stepSkeet`) |
| **Big Moments (set-pieces)** | `src/entities/BigMoments.ts`, `src/entities/moments/Moment.ts`, `src/entities/moments/*.ts` | `BridgeCollapse`, `DustWall`, `FlashFlood`, `OutlawRiders`, `Rockslide`; placed by `RunLayout.ts` |
| **Biomes, palettes, time of day, weather** | `src/world/CanyonTheme.ts`, `src/world/StrataProfile.ts`, `src/world/StrataBeds.ts`, `src/world/SkyEnvironment.ts`, `src/world/CanyonAtmosphere.ts`, `src/world/CloudShadows.ts` | 8 biomes (`kaibab`, `vermilion`, `black_gorge`, `bryce`, `painted`, `marble`, `alpine_gorge`, `himalaya`), 5 times, 6 weathers; `createBedTable(column, seed, path.strataMaxY, row)` (`StrataBeds.ts`, three.js-free, worker-safe) lays the beds inside each formation in metres from ``hashSeed(`${seed}-beds`)`` only, never the theme/path rng; row 0 is canonical, rows > 0 are facies variants with the same formation contacts; it never touches `hardnessLut` / `retreatLut` (`tests/strata-beds.test.ts` pins their bytes). `createStrataTexture(column, seed, path.strataMaxY)` (`StrataTexture.ts`, main thread, `tests/strata-lut.test.ts`) turns 8 such rows into the colour texture: 1024 x 64 RGBA8 (512 wide on mobile lite), RGB = formation colour x bed tone, partings and contact seams, pre-filtered so no bed is finer than 0.6 m; the 8 facies rows are baked out to 64 so the CPU-built mips keep them apart; A = hardness, identical in every row and mip (never filter it). The shader picks the row from `canyonStrataFacies(wPos.xz)` (~0.9 km); `main.ts` `bindStrataTexture` binds it with its `uStrataFacies` offset and disposes it in `disposeCurrentWorld`; `sampleFormationColor(strata, t, facies)` reads the same texels for rockslide boulders. On desktop (not mobile lite or far mesas) the shader takes a second tap ±2.5 m up or down for a bed warp (`canyonStrataBedWarp`) and falls back to the unwarped colour wherever the two taps' alpha differ (a formation contact), so colour contacts stay on the geometric slope breaks; hardness always comes from the unwarped tap. Next to it, from the same 8 bed tables, `createStrataTexture` builds the bed-data texture `uStrataBeds` (`StrataTexture.bedData`, RGBA16F, 4096 x 8, 512 x 8 on mobile lite, linear, no mips): R metres to the nearest bed contact, G its signed hardness contrast (bed below minus bed above), B the bed's thickness, A metres below the nearest hard lip at or above; contacts closer than two texels merge. Store only such distances and strengths there, never a bed index, phase or per-bed hash (they filter across their jumps). The rock shader reads it once, at the colour's own coordinate and facies row, for the chisel ledges, lips, undercuts and partings (fading by pixel footprint relative to the bed's thickness), the cross-bed seams and the varnish origin (curtains hang from lips, `exp(-depth / 20-120 m)`); which side of a contact a pixel lies on comes from screen derivatives of R, so that fetch stays outside every branch |
| **Terrain cliffs, mountains, DEM shadows, chunk LOD** | `src/world/CanyonTerrainKernel.ts`, `src/world/CanyonTerrainWorker.ts`, `src/world/CanyonGenerator.ts`, `src/world/BounceLight.ts` | `heroCliffSlabDisplacement` (shelves from the bed tables via `createHeroBedProfile`: one profile per facies row, blended by `computeStrataFacies` at the strata height the shader reads its beds, dip offset plus the desktop bed warp, so the shelves sit under the colour beds and chisel ledges; mobile lite has no warp in the shader and none in its hero cliff), `evalMountainRidgeY`, `projectOutwardXZ`, `sampleTerrainSurface`, `createFarIndex`; far canyon buttes are lathes from `buildButteProfile` (`src/world/ButteProfile.ts`, three.js-free): rings on the column's major contacts plus hashed cap partings, a debris skirt, decorative only (`buildHorizonMesas`, `tests/butte-profile.test.ts`); talus aprons under hard-over-soft contacts come from `src/world/TalusAprons.ts` (three.js-free: `findTalusContacts`, `talusApronFill`, `tests/talus-aprons.test.ts`) |
| **Track spline, linear sections, hazards, relief, safe line** | `src/world/CanyonPath.ts`, `src/world/RunLayout.ts`, `src/world/TrailRelief.ts`, `src/world/SafeLine.ts`, `src/world/PaceNotes.ts` | `planRun`, `LAYOUT_VERSION`, `getSurfaceInfo`, `evalInnerBerm`, `bakeSafeLine` |
| **Circuits & multi-level jumps** | `src/world/CircuitBuilder.ts`, `src/world/CanyonGenerator.ts` | `buildCircuitPath`, `JumpCrossingDef`, `PortalCutoutDef`, Lap 2/3 mutations |
| **3D death loops, corkscrews, boost pads** | `src/world/StuntTrack.ts`, `src/world/StuntBuilder.ts`, `src/entities/BikePhysics.ts` | `evalStuntFrame` (shared between visual trusses & `stepActiveStunt`) |
| **Bridges, tunnels, Moria hall, waterfalls, trestles, vents, camps, quarry** | `src/world/SectionLandmarks.ts`, `src/world/BridgeBuilder.ts`, `src/world/RockTunnel.ts`, `src/world/RoofDressing.ts`, `src/world/MoriaHallBuilder.ts`, `src/world/Waterfall.ts`, `src/world/TrestleBuilder.ts`, `src/world/ThermalVents.ts`, `src/world/BanditCamp.ts`, `src/world/QuarryProps.ts`, `src/world/CliffProbe.ts` | `SectionLandmarks.ts` aggregates all section set pieces and roof visibility |
| **River water, props, foliage, trees, formations, clearance, raycasts** | `src/world/RiverMesh.ts`, `src/world/PropInstancer.ts`, `src/world/HazardProps.ts`, `src/world/TurnSigns.ts`, `src/world/BiomeFormations.ts`, `src/world/BiomeTrees.ts`, `src/world/TrackClearance.ts`, `src/world/WorldObstacles.ts` | `TrackClearanceIndex` keeps decorative props off rideable lanes; `WorldObstacleIndex` handles bullet/glider/camera LOS |
| **Rock shaders, procedural/photoscan textures** | `src/shaders/CanyonRockMaterial.ts`, `src/shaders/ProceduralRockTextures.ts`, `src/shaders/TextureCompressionWorker.ts`, `public/textures/*` | Triplanar + strata LUT + 3-cascade shadow handoff + BC1 worker; DEV ablation bits in `src/shaders/RockDebug.ts` (`?rockDbg=`) |
| **Post-processing, GTAO, SSGI, Vol. Fog, TAA, Split-Screen** | `src/shaders/PostProcessing.ts`, `src/shaders/SsgiPass.ts`, `src/shaders/VolumetricFogPass.ts`, `src/shaders/TemporalAAPass.ts`, `src/shaders/SplitScreenRenderer.ts`, `src/core/GraphicsSettings.ts`, `src/core/DynamicResolution.ts` | Pass order & quality tiers in `PostProcessing.ts` |
| **Camera modes & Free-Fly inspection** | `src/camera/CameraRig.ts`, `src/camera/FreeFlyCamera.ts` | `third`, `side`, `top`, `first` + `F8` 6-DOF Free-Fly |
| **Input, gamepads, key remapping** | `src/core/InputManager.ts`, `src/core/ControlBindings.ts`, `src/ui/ControlsModal.ts` | 15 remappable `ControlAction`s for P1–P4, 3 gamepad presets |
| **Phone & tablet controls** | `src/ui/TouchControls.ts`, `src/core/TiltSteering.ts`, `src/core/ZoomGuard.ts`, `lineHoldRate` in `src/entities/BikePhysics.ts`, the `.touch-*` block in `src/style.css` | Steering thumb (drag / arrows / tilt; in the glider tilt banks and the thumb only pitches) + GAS / JUMP / BRAKE thumb (`#touch-cam-chip` cycles the camera, hidden in glider and split-screen; `TiltSteering.recenter` zeroes tilt on ride start and on a steer-side tap on the bike; `slideGasThumb`: the GAS touch also presses whichever of JUMP / BRAKE it slides onto; with manual tricks the mid-air BRAKE taps alternate Nac / Super and a swipe on it picks the pose, `swipeGrab`); `PlayerInput.steerHold`, `LINE_HOLD_*` constants, `enterTouchRide` in `src/main.ts` |
| **Installable app & offline play (PWA)** | `public/manifest.webmanifest`, `public/icons/*`, `pwa/sw.js`, `serviceWorker()` in `vite.config.ts`, `src/core/Pwa.ts` | `vite build` fills `pwa/sw.js` with the build's file list and writes `dist/sw.js`; `registerServiceWorker` (production only), `bindInstallButton` |
| **HUD, menus, records, ghosts, audio** | `src/ui/HUDController.ts`, `src/core/RunRecords.ts`, `src/entities/GhostRider.ts`, `src/core/AudioEngine.ts` | Procedural Web Audio synth (no audio files); dirty-checked DOM HUD Storms: `updateStorm` (`src/main.ts`) drives `AudioEngine.setWeatherBed` / `playThunder` and `SkyEnvironmentRig.flash` (`uLightning` + hemi light only, no PointLight) in monsoon and overcast. |
| **Debug snapshots & error recorder** | `src/debug/DebugSnapshot.ts`, `src/ui/DebugModal.ts` | `F9`/`` ` `` click-to-raycast bug report modal |

---

## 4. Critical Invariants & Gotchas

Violating any of these causes subtle, hard-to-diagnose bugs:

1. **Worker ↔ Main-Thread Determinism (`CanyonTerrainWorker.ts` ↔ `main.ts`):**
   - `CanyonPath` is **not** serialized across `postMessage`. Both the worker (`computeCanyonTerrainPayload`) and the main thread construct `CanyonTheme`, `StrataColumn`, and `CanyonPath` independently from `(seed, customOptions)`.
   - Any new option that affects theme, path, layout, or terrain **must** be included in `TerrainWorkerRequest`, `CanyonCustomOptions`, and `worldKey()` (`src/core/WorldKey.ts`, used by `computeWorldKey()` in `src/main.ts`) — otherwise rendered terrain will silently desync from physics, bridges, and props. `tests/world-key.test.ts` flips each option and fails if the path changes but the key does not: add new options to its flips.
   - `CanyonTerrainKernel.ts` and everything it imports must stay strictly **DOM/WebGL-free**.

2. **Visual ↔ Physics Parity:**
   - Terrain, stunts, and vents share exact math between rendering and physics: `evalInnerBerm`, `TrailRelief.height`, `CanyonPath.trailShape`, `CanyonPath.pitDepth`, `evalVentState`, `evalStuntFrame`, `CanyonPath.jumpKickerProfile` (gap-jump takeoff ramp), `gapLaunchVy` (gap launch, which `jumpClearSpeed` uses to set linear jumps' `minClearSpeed` from the baked trail). Change both sides together or keep them reading the same helper.
   - `SurfaceQuery.slopeTan` must be the true gradient of `groundY` per world metre along the trail. Grounded bikes get `vy = speed * slopeTan`, and ballistic separation in `BikePhysics` launches them the moment that outruns the surface, so a minimum or rounded-up slope on a ramp makes the bike take off at the ramp's start instead of its lip.
   - `s` is not metres: on linear runs it follows the canyon, so a bridge's deck can run 2-3.7x its `s` span. `PathSample.arcScale` / `path.arcScaleAt()` is world metres per unit `s` (measured from `trailPos` on every branch; set it on any new sample array) and `slopeTan` is per world metre: divide any distance or `speed * dt` by it before adding it to `s`, and measure gaps and flights in metres (`advanceWorldS`, `worldLengthBetween`, `jumpClearSpeedOf`, `getCollapsedBridgeGap`).
   - `CanyonGenerator.sampleTerrainSurface` uses the exact quad triangulation `(a, b, d)` / `(b, e, d)` from `CanyonTerrainKernel.ts`.
   - `WALL_CLEARANCE = 1.05` (`RunLayout.ts`) must stay aligned with bike wall-clamp clearance in `BikePhysics.ts` and `SafeLine.ts`.
   - Wall reshaping (hero cliff slabs, talus, strata-following geometry) must leave the trail columns on the physics surface and keep hero-cliff vertices less than 2.4 m above the trail at least `0.65 m x trail weight` behind the toe (the `headClear` / `safeProtrude` floor in `CanyonTerrainKernel.ts`). `tests/terrain-payload.test.ts` checks this, plus byte-identical rebuilds and matching chunk seams, without golden hashes.
   - Decorative formations/trees (`BiomeFormations.ts`, `BiomeTrees.ts`) must query `TrackClearanceIndex` (`TrackClearance.ts`) so nothing clips into `main` or `alt` lanes, bridges, or jump arcs.

3. **Track Coordinate System & Circuit Wraparound:**
   - Track coordinates are `(s, d, y)` where `s` is arc length (metres), **`+d` is rider's right**, **`-d` is rider's left**, and `y` is world elevation.
   - Always use `path.wrapS()`, `path.advanceS()`, and `path.wrapDelta()` when computing track distances so circuits wrap cleanly across `s = 0 == totalLength`.
   - Multi-tier circuits distinguish canyon cross-section coordinate `canyonU` (`DualWallRowSample`) from track `s`, with upper tiers strictly higher (`>= +44m`) and further back (`>= +34m`) to avoid heightfield folding.
   - Linear/wide valleys use `projectOutwardXZ` in `CanyonTerrainKernel.ts` to prevent inner-bend wall folding; `mesa_ring` (`isRingCanyon`) requires periodic circular trig in `heroCliffSlabDisplacement` so there is no seam at `u = 0` (its block joints use a whole number of hashed cells around the ring).
   - Canyon hero cliffs take their shelves from the bed table (`StrataBeds.ts`, row 0) at `worldY + computeStrataDipOffset(x, z)` metres up the column, through `createHeroBedProfile(strataCol, seed, path.strataMaxY)`, built inside `computeCanyonTerrainPayload` so the worker and main thread get the same beds. Keep its seeds on `hashSeed` strings, never a theme or path `rng` draw. Alpine and Himalaya joints use hashed cells (`jitteredCell`), not `sin` / `fract` periods.
   - Talus aprons (`TalusAprons.ts`) only ever fill in front of upper-wall and lower-gorge columns, never the hero, trail, toe or lip columns: they stop 14 m above the hero cliff top (`UPPER_APRON_FLOOR`) and 15 m below the trail lip, and each fill is the smallest of a 34 deg repose line, a taper to the apron's foot and a cap, all read from the column's own profile (`leftUpperShape` / `rightUpperShape` / `lowerShape`) with the swell constant down a column, so the wall stays a heightfield with no overhang. They write the `geoMetas` talus channel, which the shader's rubble masks read. Mountain biomes get none.
   - Chunk normal continuity relies on 1-row overlap trimming in `CanyonTerrainKernel.ts` and keeping boundary rows intact in `CanyonGenerator.createFarIndex`.

4. **CPU ↔ GPU Shader Parity:**
   - `computeStrataCoord` ↔ `CANYON_STRATA_COORD_GLSL` (`StrataProfile.ts`).
   - `computeStrataFacies` ↔ `CANYON_STRATA_FACIES_GLSL` (`StrataProfile.ts`; uint-hashed lattice, bit-identical) and `sampleFormationColor` ↔ the `uStrataLUT` fetch (`StrataTexture.ts`: level 0 texels, bilinear in linear light); `sampleStrataBedData` ↔ the `uStrataBeds` fetch (the float values before half rounding). `computeStrataBedWarp` / `strataBedWarpKeep` (`createStrataAlphaRow`, the texture's alpha) ↔ the desktop `canyonStrataBedWarp` / `bedWarpKeep`: the hero cliff (`heroStrataAt` in `CanyonTerrainKernel.ts`) reads its shelves where the shader reads its beds; `tests/strata-lut.test.ts` checks the tables, alpha and constants.
   - `cloudCoverageAt` / `sunScaleAt` ↔ `CLOUD_SHADOW_GLSL` (`CloudShadows.ts`).
   - Tone mapping is intentionally `THREE.NeutralToneMapping` (Khronos PBR Neutral) to keep desert sandstone hues faithful.

5. **Helmet Cam Motion-Blur & TAA Masking (`PostProcessing.ts`):**
   - `BikeMaskPass` identifies the player vehicle/rider by checking top-level `scene.children` for `root.userData?.playerMaskUuid === root.uuid` (set in `DirtBike.ts`), **not** Three.js `layers`. Keep this `userData` contract intact if adding new first-person player attachments.

6. **Mobile Lite (`IS_MOBILE_LITE`) & Zero-Allocation Hot Paths:**
   - On `IS_MOBILE_LITE` (`DeviceProfile.ts`): keep `NUM_POINT_LIGHTS === 0` (no `PointLight`s in `PistolCombat`, `BarrelExplosionFX`, etc.), use `createEntitySurfaceMaterial` (`MeshStandardMaterial` vs desktop `MeshPhysicalMaterial`), respect `#define CANYON_MOBILE_LITE 1` in `CanyonRockMaterial.ts`, and keep textures `<= 512px`.
   - Never allocate `THREE.Vector3` / `Matrix4` / `Quaternion` or geometries inside per-frame or 120 Hz physics loops; use pre-allocated scratch objects and pooled FX (`BarrelExplosionFX`, `PistolCombat`, `RoostFX`).
   - In the physics step use `CanyonPath.samplePathInto` / `getSurfaceInfoInto` with a scratch made by `createPathSample` / `createSurfaceQuery`, one per call site: the next call overwrites it, so never store it. `samplePath` / `getSurfaceInfo` still allocate, for build-time callers that keep results.
   - Any new world geometry, materials, or textures created per-seed **must** be disposed in `disposeCurrentWorld()` (`src/main.ts`) / the owning rig's `dispose()`.
   - A WebGL context restore empties every render target: anything drawn once and kept (sky cube, PMREM `scene.environment`, far shadow cascades, post history) must be redrawn from `handleContextRestored` (`src/main.ts`). CPU-backed textures re-upload by themselves as long as their data is kept.

7. **Touch Line Hold Is a Heading, Not a Turn Rate (`PlayerInput.steerHold`, a touch option that is OFF by default):**
   - With Line Hold on, `steerAxis` means "heading relative to the trail" (0 = ride parallel to it). `BikePhysics.lineHoldSteer` turns that into the ordinary handlebar command, capped at full lock, and the manual drift physics below it is untouched: do not give touch its own tyre model. In the air (Auto Tricks on) the same target is chased at `AIR_STEER_RATE`.
   - It relies on `roadYawRate`, measured where the trail's bend is added to `headingOffset`. Anything new that rotates `headingOffset` with the trail must feed it too, or the bike will lag every bend.
   - Keyboards, gamepads and split-screen players stay on raw turn-rate steering (`steerHold` false). Touch sensitivity changes the pad's throw in `TouchControls`, never the axis in `InputManager`.
   - `TouchControls` places everything with `inset-inline-start/-end`; left-handed mode is just `direction: rtl` on `#touch-controls`, so use logical properties for anything added there. Tune against a simulated thumb (reaction delay + tremor + an off-centre anchor), not by feel on a desktop: `tests/invariants.test.ts` shows how to drive `BikePhysics` headless.

8. **Auto-Aimed Shots Are Settled by Dice (`HitDice.ts`), Hand-Aimed Shots by the Sight:**
   - `PistolCombat` still finds the target geometrically (cone, line of sight, blockers). Only then, and only if `setAutoAimed(true, ...)` was called for this frame (auto-aim is placing the sight), does `dice.roll` decide hit, miss or crit. Never roll for a shot the player aimed by hand, and never let a roll hit something the geometry rejected.
   - A miss must still spend the round and draw a tracer (`missPast`); a crit sets `ShotHitResult.critical`, which pays a bandit body shot as a headshot. With auto-aim on the sight is not drawn (`sightHidden` in the HUD snapshot), so the tracer and the hit marker are the only feedback: keep both.
   - `HitDice.ts` stays free of three.js and the DOM, takes its randomness as a constructor argument, and reuses one `ShotRoll` object (firing must not allocate). Change the odds in its constants and keep `tests/invariants.test.ts` in step.

9. **Adding a New Big Moment or Changing Run Layouts:**
   - New Big Moments implement `Moment` (`src/entities/moments/Moment.ts`), use `MomentHooks` (never reach into `CanyonRideApp`), respect `rider.assist` and `rider.isRespawning`, clean up persistent hooks (`rumble(0)`, `dustVolume(null)`, `rider.shove = 0`, `rider.flooded = false`) on reset/exit, and register in `BigMoments.ts` + `RunLayout.ts`.
   - If you change `RunLayout.ts` in a way that alters track length/layout for existing seeds, bump `LAYOUT_VERSION` so saved records/ghosts stay separated. If only Forgiving-gaps linear layouts change, bump `FORGIVING_LAYOUT_REVISION` instead so Strict records survive.
   - Standard bandits obey assist too: `RidingState.assist` / `ExtraRiderInfo.assist` make `fireAtRider` aim 2-3.5 m beside the rider (seeded `shotRng`).
   - Strict and Forgiving must lay out the same run for a seed: never skip a `rng` draw based on `forgivingGaps` (draw first, then combine).

10. **The Service Worker Only Knows What the Build Tells It (`pwa/sw.js`, `vite.config.ts`):**
   - `dist/sw.js` is generated: scripts, styles, workers, the manifest and icons are stored on install and must all download (`SHELL`); `public/textures/*` are stored best-effort (`EXTRAS`). A new file under `public/` is picked up automatically, but a file the game fetches from anywhere else is not available offline until the list or the `fetch` handler covers it.
   - Pages are network-first (so a deploy shows at once), build files cache-first under a cache named by the build's hash. If a shipped file can change without its name or contents changing the hash in `serviceWorker()`, visitors keep the old copy: add it to the hash.
   - Never register the worker on the dev server (it would serve stale modules), and keep `start_url` in the manifest free of a seed so the installed app opens on a random canyon.

11. **Collision Is Not Render Visibility (`WorldObstacles.ts`):**
   - `WorldObstacleIndex.castRay` ignores `Object3D.visible`, because that flag is driven by distance culling, per-viewport culling in split-screen, and roof hiding for the side/top cameras. To remove a structure from bullet/LOS/glider collision, set `userData[COLLIDER_OFF] = true` on it or on a group inside its registered structure (see `QuarryProps.ts` barricades), alongside hiding it.
   - Run-start state of collapsed bridges lives in `CanyonPath.resetCollapsedBridges()`; do not `clear()` `collapsedBridgeIds` directly, or the seed's pre-broken linear bridges become rideable air. A linear deck that falls during the run goes in `brokenDeckIds` (open air end to end, respawns move past it), which that reset also clears.

12. **Run Mutators Are Runtime Rules Only (`Mutators.ts`):** they never feed the worker, `computeWorldKey`, path, theme or terrain. They add `mutatorSuffix` to `recordKey()` (empty when none, so old records survive) and are ignored in split-screen and the glider (`activeMutators()` in `src/main.ts`). On today's daily canyon (`isDailyCanyon`) the date-seeded `dailyMutator(seed)` replaces the player's picks. Low Gravity is `BikePhysics.gravityScale`; Pacifist goes through `enemiesOn()`, never `enemiesEnabled`.

---

## 5. Persistence (`localStorage` Keys)

- Gameplay switches (`src/main.ts`): `canyonride_assist_v1`, `canyonride_autoaim_v1`, `canyonride_autothrottle_v2`, `canyonride_autotricks_v1`, `canyonride_audio_v1`, `canyonride_camera_v1`, `canyonride_enemies_v1`, `canyonride_forgiving_gaps_v1`, `canyonride_mutators_v1` (JSON array of mutator ids), `canyonride_circuit_mode_v1`, `canyonride_two_player_v1`, `canyonride_player_count_v2`, `canyonride_pvp_collide_v1`, `canyonride_pvp_shoot_v1`, `canyonride_split_layout_v1`.
- Touch controls (`src/main.ts`, `TouchControls.ts`): `canyonride_touch_steer_v1` (`drag` / `arrows` / `tilt`), `canyonride_touch_linehold_v1`, `canyonride_touch_autofire_v1`, `canyonride_touch_swap_v1`, `canyonride_touch_coach_v1` (rides the first-run tips have been shown on).
- Career (`src/core/Career.ts`, DOM-free): `canyonride_career_v1` holds lifetime solo totals and the chosen bike livery; unlocked liveries are derived from the totals (`LIVERY_UNLOCKS`). Split-screen riders keep the fixed P1-P4 liveries.
- Graphics (`GraphicsSettings.ts`): `canyonride_graphics_v2`.
- Controls (`ControlBindings.ts`): `canyonride_controls_v1`.
- Records & ghosts (`RunRecords.ts`): `canyonride_records_v1`, `canyonride_ghost_v1:<key>`, `canyonride_daily_v1` (`{lastDay, streak, bestStreak, mutatorsCleared, freezes}`; `dailyRoute(now)` picks the daily's route from the UTC weekday, and `isDailyCanyon` compares against it; `sanitizeDaily` fills fields old saves lack).

---

## 6. Built-In Dev, Debug & Visual Inspection Harness

Use these when reproducing bugs or verifying visual/physics changes in a browser against `npm run dev`:

### URL Query Parameters
- **World & Mode:** `?seed=KAIBAB-402` (without it every visit opens on a random seed; see below), `?daily`, `?route=descent|climb|circuit|glider`, `?biome=kaibab|vermilion|black_gorge|bryce|painted|marble|alpine_gorge|himalaya`, `?time=dawn|morning|noon|golden|sunset`, `?weather=clear|partly_cloudy|overcast|dust_storm|monsoon|snowfall`, `?style=<LinearArchetype>`, `?circuit=<CircuitArchetype>`, `?circuitMode=race|hotlap`, `?gaps=strict|forgiving`, `?enemies=on|off`, `?mutator=glass,timeattack,pacifist,lowgrav` (run mutators, solo bike only; see `src/core/Mutators.ts`).
- **Players & Camera:** `?players=1|2|3|4`, `?splitLayout=side|stack`, `?collide=on|off`, `?pvpShoot=on|off`, `?cam=third|side|top|first`, `?zoom=<dist>`, `?assist=on|off`, `?autoaim=on|off` (default on for touch), `?autogas=on|off` (default off everywhere), `?autotricks=on|off`, `?audio=on|off` (sound is saved; default off). Camera and `?enemies=` are saved too.
- **Seeds and the address bar:** every visit opens on a random seed, and `syncSeedUrl` (`src/main.ts`) writes the canyon on screen into the URL as `?seed=` so the address can be copied to share it. It also marks the history entry (`history.state.canyonSeedByGame`); `revisitingOwnSeed` uses that mark, and the navigation type, to tell the game's own seed on a refreshed or restored tab (roll a new one) from a link somebody followed (open that canyon). Anything that calls `pushState` must carry the mark over. The dev server skips the check and keeps the seed across reloads so `?shot=` / `?startS=` captures stay repeatable. `?daily` survives refreshes.
- **Touch Controls:** `?steer=drag|arrows|tilt`, `?linehold=on|off` (default off), `?autofire=on|off`, `?lefty=on|off`, `?fullscreen=off` (Android otherwise goes full screen when a ride starts). Combine with `?touch=1&quality=mobile` to see the phone UI on a desktop.
- **Graphics & Device Emulation:** `?preset=ultra|balanced|fast`, `?dynamicRes=on|off`, `?motionBlur=0..200`, `?depthBlur=0..200`, `?quality=mobile|high` (forces `IS_MOBILE_LITE` on/off), `?touch=1|0`, `?msaa=0|2|4` (pins the scene's MSAA sample count for cost/quality comparison; default 4).
- **DEV-Only Start / Capture Hooks (`import.meta.env.DEV`):**
  - `?startS=680&branch=main|alt&d=0&lap=1|2|3` — teleport start position/lap (on circuits the sectors behind `startS` count as ridden, so the next start/finish crossing completes the lap).
  - `?shot=title` — title vista with all HUD hidden.
  - `?shot=ride&t=4&s=680&branch=alt&d=0&cam=first` — hides HUD, auto-throttles for `t` seconds, then freezes on pause (deterministic screenshot capture, disables dynamic resolution).
  - `?freecam=1&camPos=x,y,z&camTarget=x,y,z` (or `&camYaw=deg&camPitch=deg`, or live hash `#fc=x,y,z,...`) — jump straight into 6-DOF Free-Fly inspection.
  - `?gpu=force` — a software-WebGL browser (headless Chromium + SwiftShader) runs the real desktop path instead of the cheap fallback: the desktop rock shader at the chosen texture quality, PCF shadows, post-processing, and no sustained-low-fps switch to fast mode (`devForceGpu` in `src/main.ts`). Use it for headless captures of what a real GPU shows; turn GTAO/SSGI/fog/TAA off with `setGraphicsSettings` to keep frames affordable. Timings are still meaningless.
  - `?rockDbg=<bits>` — per-term ablation mask for the canyon rock shader (`src/shaders/RockDebug.ts`): a number or names joined by `,` (`?rockDbg=grey,flatNormal`). Bits: 1 strata LUT flat, 2 chisel ledges/joints off, 4 photo albedo + ARM off, 8 photo normals off, 16 biome detail off, 32 macro sun shadow (DEM, far cascades, alcove) off, 64 micro sun shadows off, 128 varnish/scars off, 256 cross-bedding off, 512 `macroWeather` off, 1024 strata LUT smoothed +-13 m, 2048 strata facies rows off (row 0 everywhere, no bed warp), 4096 triplanar weights as albedo, 8192 grey albedo, 16384 vertex normal only, 32768 strata colour bed warp off, 65536 bed-data ledges / lips / undercuts / partings off (joints kept), 131072 varnish not anchored under lips, 262144 bed data as albedo (red contact distance / 2 m, green side of the contact, blue bed thickness / 20 m). The snippets compile only with `CANYON_ROCK_DEBUG` (int uniform `uRockDbg`), which is defined only on the dev server once a mask is set: production and plain dev pages get byte-identical shader source. New rock-shader terms should get a bit here (and in `ROCK_DEBUG_BITS`) so they can be ablated and timed with `profileGpu({ splitScene: true })`.

### Runtime Console API (`window.__CANYON_RIDE__`)
Exposed in `src/main.ts` (`exposeTelemetry()`):
- `getState()` — full snapshot of phase, `worldReady`, seed/route/biome/weather, rider `(s, d, y, branch, speedKmh, grounded, hp)`, score, `runTime`, `drops`, `bridges`, `jumpCrossings`, split-screen `players[]`, `glider` stats, `touch` (options plus the live `steerAxis` / `throttle` / `brake` / `jumpHeld` the on-screen controls are sending), `shotDice` (rolls, hits, crits and the last roll for auto-aimed shots), `nuggets` (`collected` / `total` / `spots` for P1; per-player `nuggets` in `players[]`), FPS, `renderScale`, and `graphicsSettings`.
- `startRun()`, `setCameraMode(mode)`, `toggleCamera()`, `setTopDistance(dist)`, `setTouchMode(bool)`, `setGraphicsSettings(patch)`, `setSplitScreenOptions(opts)`.
- `setFreeCam(enabled, { x, y, z, yawDeg, pitchDeg, lookAt, showRoofs, hideHud })`, `getFreeCamState()`.
- `openDebugSnapshot()`, `closeDebugSnapshot()`, `openControlsModal(player)`, `getControlProfile()`.
- `await fastForward(seconds)` (dev server only) — runs `seconds` of game time through the loop's own step code (`stepPlaying` in 20 fps frames, so solo, glider and split-screen alike) without rendering, stops early when the phase leaves `playing`, then renders and resolves with `getState()`. Keys held with `page.keyboard.down` keep applying. Software WebGL rides a whole descent in ~10 s:
  ```js
  await page.evaluate(() => window.__CANYON_RIDE__.startRun());
  const st = await page.evaluate(() => window.__CANYON_RIDE__.fastForward(120)); // st.phase === 'finished'
  ```
- `setRockDebug(bits | 'names')`, `getRockDebug()` (dev server only) — set the `?rockDbg=` mask live (the first call recompiles the scene's materials; later calls only change the uniform) and read it back with the bit table. `__app` (dev server only) is the `CanyonRideApp` itself, for probe scripts that need the world path or chunk meshes.
- `audioLevel()` (dev server only) — `{ rms, left, right }` of the last ~43 ms reaching the speakers (`AudioEngine.outputLevel`, analysers tapped after the compressor on the first call, so that call reads 0). Launch Chromium with `--autoplay-policy=no-user-gesture-required` and click START (a key press also unlocks audio); with `?audio=on` a ride reads ~0.04-0.07 and a pause falls below 0.005 within ~1 s.
- `await profileGpu({ frames?: 180, splitScene?: false })` — mean GPU milliseconds per frame by render pass, shadow map and (with `splitScene: true`) by what the scene pass draws (`src/debug/GpuProfiler.ts`, needs `EXT_disjoint_timer_query_webgl2`). Labels are exclusive and add up to the frame. Timing every draw call has overhead of its own, so use `splitScene` runs for proportions and plain runs for absolute pass costs. Keep the Browser pane visible while measuring, raise the viewport until the frame rate drops below the display's refresh rate, and use `?shot=ride&t=40&s=<start>` for a repeatable ride.

### Measured GPU Costs (Radeon RX 6800, 2560x1440, seed `KAIBAB-402`; re-measure with `profileGpu` before optimizing)
- Ultra frame 12.3 ms: rock shader ~40%, cinematic composite 13%, GTAO 13%, SSGI 10%, props / sky & clouds / volumetric fog ~4% each, TAA 2%, both shadow passes together 2%.
- Rock shader, same frame: 4.6 ms at Ultra textures, 3.5 at High, 3.4 at Medium; shadows High to Low saves ~0.3 ms. About 3.2 ms remains at the lowest settings, and at 1440p ~87% of the cost is per pixel.
- **Tried and rejected:** a terrain depth pre-pass (0.08 ms to draw) left the rock shader time unchanged in three different views, so overdraw is not the cost; and dropping 4x MSAA saves ~9% but makes edges flicker (see `sceneSamplesFor` in `PostProcessing.ts`).

### In-Game Inspection Hotkeys
- **`F8`**: Toggle 6-DOF Free-Fly camera (`WASD` move, `E`/`Space` up, `Q`/`C`/`Ctrl` down, mouse drag/arrows look, `Shift`/`Alt`/wheel speed, **`R`** toggle tunnel roofs, **`H`** toggle HUD).
- **`F9` or `` ` ``**: Open Debug Snapshot modal (captures WebGL frame immediately, click anywhere on the screenshot to raycast 3D world/track `(s, d, y)` coordinates, copies full Markdown bug report + deep-link repro URL + recent console errors).
