# Canyon Ride

A procedural 3D desert canyon dirt-bike descent, aerial stunt, and pistol-shooting game built with Three.js and TypeScript.

## Gameplay & Features

- **Procedural Canyon Descent (1 to 2.5 min runs)**: Seeded stepped stratigraphy, vertical sandstone fractures, desert varnish, golden-hour storm-break lighting, mauve-gold aerial perspective, and the winding canyon river below.
- **A Different Run Every Seed**: Each canyon deals its own mix of sections, from rhythm lines, trick bowls and rock tunnels to waterfall crossings, wall rides and bandit camps, and builds to a finale. Every canyon type favours different ones.
- **Riding That Matters**: Fast corners push you wide. Brake, slide or use the rut to hold them, and mind sand, slickrock and rain. Dodge, hop or jump boulders, logs and washed-out gaps, and pick the risk or safe side where the trail splits.
- **Big Moments**: Rockslides, flash floods, dust walls, outlaw riders and collapsing bridges, steered by the weather.
- **Assist Switch**: Holds corners and steers around hazards for an easier ride.
- **Goals, Medals & Ghosts**: Three goals per canyon earn bronze, silver and gold. Race the ghost of your best run, or ride the same daily canyon as everyone else.
- **Airborne Tricks**: Perform backflips, frontflips, 360/720 spins, motocross whips, one-handed Nac-Nacs, and Superman seat-grabs—while firing your pistol mid-air.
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
| `Q` / `E` | One-Handed Nac-Nac / Superman Seat-Grab (Air) |
| `Mouse` + `Left Click` (or `F`) | Aim & Fire Desert Pistol |
| `R` | Reload (Faster Airborne Trick Reload!) |
| `V` or `C` | Next Camera Mode |
| `M` | Mute / Unmute Audio |
| `Esc` / `P` | Pause |

### Phones & tablets

Works the same upright or sideways. Throttle, aiming, firing and reloading are automatic by default.

| Touch | Action |
| :--- | :--- |
| One thumb, anywhere on its side | Drag sideways to pick a line across the trail · let go and the bike follows the trail |
| `JUMP` | Hold to preload · release to pop |
| `BRAKE` | Hold before tight turns · brake while steering to slide |
| Tap the open view | Aim and fire at that spot |

Under **Customize** (and in the pause menu): steer with left/right **arrows** or by **tilting** the phone instead of dragging, swap the buttons to the left thumb, turn **Line Hold** off for raw handlebar steering, or turn **Auto Fire** off for a `FIRE` button.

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
4. The workflow will automatically build `dist/` and publish the game to your GitHub Pages URL. You can also append `?seed=YOURSEED` to share specific canyon runs, `?daily` for today's canyon, or `?assist=on` to start with Assist.
