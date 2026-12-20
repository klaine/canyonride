# Canyon Ride

A procedural 3D desert canyon dirt-bike descent, aerial stunt, and pistol-shooting game built with Three.js and TypeScript.

## Gameplay & Features

- **Procedural Canyon Descent (1 to 2.5 min runs)**: Seeded stepped stratigraphy, vertical sandstone fractures, desert varnish, golden-hour storm-break lighting, mauve-gold aerial perspective, and the winding canyon river below.
- **A Different Run Every Seed**: Each canyon deals its own mix of sections, from rhythm lines, trick bowls and rock tunnels to waterfall crossings, wall rides and bandit camps, and builds to a finale. Every canyon type favours different ones.
- **Riding That Matters**: Fast corners push you wide. Brake, slide or use the rut to hold them, and mind sand, slickrock and rain. Dodge, hop or jump boulders, logs and washed-out gaps, and pick the risk or safe side where the trail splits.
- **Big Moments**: Rockslides, flash floods, dust walls, outlaw riders and collapsing bridges, steered by the weather. Between them a lone tail rider may pull alongside and try to ram you off the line until you shoot him or shake him off.
- **Assist Switch**: Holds corners and steers around hazards for an easier ride.
- **Goals, Medals & Ghosts**: Three goals per canyon earn bronze, silver and gold. Race the ghost of your best run, or ride the same daily canyon as everyone else. Strings of gold nuggets line every bike run (worth double on the high lines and gap jumps), with a bonus goal for collecting them.
- **Run Mutators**: Title-card rule twists for solo bike runs, each with its own records and ghost: Glass Cannon (one crash ends the run, score x1.5), Time Attack (a 45 s clock that clean sections refill, x1.25), Pacifist (no bandits, x1.3) and Low Gravity. The daily canyon brings its own date-seeded twist instead, and tracks your best streak and twists cleared. The daily run rotates through the week (rim to river, climb, circuit, glider flight), and a missed day is covered by a streak freeze (earned every 7 days, up to two).
- **Career & Liveries**: Solo runs add up to lifetime totals (finishes, golds, flips, headshots, daily streak) that unlock extra bike liveries, picked on the title card.
- **Airborne Tricks**: Perform backflips, frontflips, 360/720 spins, motocross whips, one-handed Nac-Nacs, Superman seat-grabs, and the manual-only Heel Clicker (Q + E together)—while firing your pistol mid-air.
- **Pistol Combat & Hazards**: Shoot bullseye targets, aerial hanging steel plates, explosive fuel barrels, and armed canyon bandits with telegraphed shots.
- **Four Camera Modes**: 3rd-person chase, side-scroller, from above and helmet cam (`V`).

## Controls

| Input | Action |
| :--- | :--- |
| `W` / `Up` | Accelerate (Ground) · Frontflip (Air) |
| `S` / `Down` | Brake (Ground) · Backflip (Air) |
| `A` / `D` or `Left` / `Right` | Steer (Ground) · Add Brake to Slide · 360 Spin (Air) |
| `Shift` + `A` / `D` | Motocross Tailwhip (Air) |
| `Space` | Hold to Preload Suspension · Release to Pop |
| `Q` / `E` | One-Handed Nac-Nac / Superman Seat-Grab (Air); both together: Heel Clicker (manual only) |
| `Mouse` + `Left Click` (or `F`) | Aim & Fire Desert Pistol |
| `R` | Reload (Faster Airborne Trick Reload!) |
| `V` or `C` | Next Camera Mode |
| `M` | Mute / Unmute Audio |
| `Esc` / `P` | Pause |

### Phones & tablets

Works the same upright or sideways. Aiming, firing and reloading are automatic by default.

| Touch | Action |
| :--- | :--- |
| One thumb, anywhere on its side | Drag sideways to steer · further turns harder |
| `GAS` | Hold to accelerate. Your thumb can stay on it: slide up onto `JUMP` or across onto `BRAKE` without lifting |
| `JUMP` | Hold to preload · release (or slide back off) to pop |
| `BRAKE` | Hold before tight turns · brake while steering to slide |
| Tap the open view | Aim and fire at that spot |

Under **Customize** (and in the pause menu): steer with left/right **arrows** or by **tilting** the phone instead of dragging, swap the buttons to the left thumb, turn **Auto Throttle** on to drop the `GAS` button, turn **Line Hold** on so the bike follows the trail whenever you let go, or turn **Auto Fire** off for a `FIRE` button. While riding, the small `CAM` chip under the pause button cycles the camera, and in tilt mode a tap on the steering side takes the way you hold the phone as level (a ride also starts with it level).

### Auto-aim and the dice

When auto-aim does the pointing, a hit is no longer a sure thing: each shot rolls a d20, adds the rider's modifiers and has to beat the target's defence. Fuel drums and bullseyes are easy, clay pigeons in flight less so, bandits harder, heads hardest. Long range, high speed and shooting mid-air cost points; point-blank range and a sight held steady on its target add them. A natural 1 always misses and a natural 20 is a critical hit, which pays a body shot as a headshot. Shots you aim yourself are never rolled for: the sight decides.

## Install as an app

Canyon Ride is a progressive web app. On Android and desktop Chrome or Edge, press **INSTALL AS AN APP** on the title card (or use the browser's install button); on iPhone and iPad, use Share, then **Add to Home Screen**. The installed game opens full screen and, once it has loaded while online, plays without a connection.

## Local Development

```bash
npm install
npm run dev
```

To build for production:

```bash
npm run build
npm run preview
```

## Deploying to GitHub Pages

This repository includes `.github/workflows/deploy.yml` and configures Vite with `base: './'`.

1. Push the repository to GitHub on the `main` branch.
2. In your GitHub repository, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **GitHub Actions**.
4. The workflow will automatically build `dist/` and publish the game to your GitHub Pages URL. The game opens on a new random canyon every visit and shows its seed in the address bar, so copying the address shares that canyon (the link opens it; refreshing rolls a new one). You can also write `?seed=YOURSEED` yourself, `?daily` for today's canyon, or `?assist=on` to start with Assist.
