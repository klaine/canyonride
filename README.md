# Canyon Ride

A procedural 3D Grand Canyon dirt-bike descent, aerial stunt, and pistol-shooting game built with Three.js and TypeScript.

## Gameplay & Features

- **Procedural Grand Canyon Descent (~1.5 min runs)**: Seeded stepped stratigraphy, vertical sandstone fractures, desert varnish, golden-hour storm-break lighting, mauve-gold aerial perspective, and the winding Colorado River below.
- **Spline-Assisted Ledge Riding**: Smooth trail-curve steering assist lets you carve across cliff ledges, launch off kickers, plunge down strata step drops, and stay nimble while aiming.
- **Airborne Tricks**: Perform backflips, frontflips, 360/720 spins, motocross whips, one-handed Nac-Nacs, and Superman seat-grabs—while firing your pistol mid-air.
- **Pistol Combat & Hazards**: Shoot bullseye targets, aerial hanging steel plates, explosive fuel barrels, and armed canyon bandits with telegraphed shots.
- **Dual Camera Modes**: Toggle seamlessly between 3rd-person chase cam and 1st-person helmet/handlebar cam (`V`).

## Controls

| Input | Action |
| :--- | :--- |
| `W` / `Up` | Accelerate (Ground) · Frontflip (Air) |
| `S` / `Down` | Brake (Ground) · Backflip (Air) |
| `A` / `D` or `Left` / `Right` | Steer Across Ledge (Ground) · 360 Spin (Air) |
| `Shift` + `A` / `D` | Motocross Tailwhip (Air) |
| `Space` | Hold to Preload Suspension · Release to Pop |
| `Q` / `E` | One-Handed Nac-Nac / Superman Seat-Grab (Air) |
| `Mouse` + `Left Click` (or `F`) | Aim & Fire Desert Pistol |
| `R` | Reload (Faster Airborne Trick Reload!) |
| `V` or `C` | Toggle 3rd-Person / 1st-Person Helmet Cam |
| `M` | Mute / Unmute Audio |
| `Esc` / `P` | Pause |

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
4. The workflow will automatically build `dist/` and publish the game to your GitHub Pages URL. You can also append `?seed=YOURSEED` to share specific canyon runs.
