#!/usr/bin/env python3
"""Take the horizontal bands out of the cliff_side photoscan (public/textures/cliff_side_*_1k.jpg).

The Poly Haven cliff_side scan is about ten evenly spaced ledges per tile. Tiled on every desert wall it
draws 1.4 m stripes to the horizon, a brick-wallpaper look up close, and chevrons where triplanar
projection switches axis on corrugated walls. This script flattens the bands in the data, once, offline:

  diffuse  per row, divide luminance by a smoothed local row-mean profile (wide along the row, about
           10 px across rows), keeping KEEP (15%) of the original banding. Every channel is scaled by the
           same ratio, so chroma (the rust band's hue) is kept and only its brightness flattens. The mean linear
           brightness is kept too: the shader divides the photo by a fixed mean (meanCliff).
  ARM      the same for the AO channel (R). Roughness and metal are left alone.
  normal   the vertical (green, OpenGL +Y) component's deviations are scaled by NOR_GAIN and their
           row-coherent part once more by NOR_COHERENT_KEEP, which softens the horizontal ledge lips and keeps
           vertical joints (red) and grain; the normal is then renormalised (Z recomputed).

All filters wrap, so the textures still tile. The results are written as 4:2:0 baseline JPEG at quality
100, like the originals, under the same names (the game, the texture worker and the service worker know
them by name; vite.config.ts hashes public/ file contents into the service-worker version, so visitors
get the new copies).

It MUST run on the ORIGINAL files. Running it on its own output would flatten the photo further, so it
measures the diffuse's row-mean luminance std first and refuses when it is already below
ALREADY_DONE_STD (originals: about 0.045; processed: about 0.009). The originals are not kept in the
repo as separate files; take them from git history, which is what --from-rev does:

  python3 scripts/deband_cliff_photo.py --from-rev c6232fd        # originals from the commit that added them
  python3 scripts/deband_cliff_photo.py                            # process public/textures in place
  python3 scripts/deband_cliff_photo.py --check                    # only print the banding measures
  python3 scripts/deband_cliff_photo.py --out /tmp/x               # write elsewhere (preview)

Needs Python 3 with numpy and Pillow. Run it from the repository root.
"""

from __future__ import annotations

import argparse
import io
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

TEX_DIR = Path('public/textures')
NAMES = {
    'diff': 'cliff_side_diff_1k.jpg',
    'arm': 'cliff_side_arm_1k.jpg',
    'nor': 'cliff_side_nor_gl_1k.jpg',
}

KEEP = 0.15            # fraction of the original row banding kept (diffuse luminance, AO)
SIGMA_ALONG = 192.0    # px, gaussian along a row: the profile follows bands that wander across the tile
SIGMA_ACROSS = 4.0     # px, gaussian across rows (~10 px wide): thin crack rows flatten too, not just the beds
NOR_GAIN = 0.6         # the normal's green (vertical) deviations are scaled by this: ledge lips damped 0.6x
NOR_COHERENT_KEEP = 0.65  # and the row-coherent part of them once more (0.6 x 0.65 = 0.39 of it is kept)
NOR_SIGMA_ACROSS = 1.5 # px: ledge lips in the normal map are thin, keep their profile sharp
NOR_SIGMA_ALONG = 192.0 # px along a row for the normal's ledge profile
ALREADY_DONE_STD = 0.02
TARGET_STD = 0.012
LUMA = np.array([0.2126, 0.7152, 0.0722])


def gauss_wrap(a: np.ndarray, sigma: float, axis: int) -> np.ndarray:
    """Circular gaussian blur along one axis (FFT), so the tile edges stay continuous."""
    if sigma <= 0:
        return a
    n = a.shape[axis]
    k = np.exp(-2.0 * (np.pi * np.fft.fftfreq(n) * sigma) ** 2)
    shape = [1] * a.ndim
    shape[axis] = n
    return np.real(np.fft.ifft(np.fft.fft(a, axis=axis) * k.reshape(shape), axis=axis))


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, None)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def row_profile(ch: np.ndarray, sigma_across: float, sigma_along: float = SIGMA_ALONG) -> np.ndarray:
    return gauss_wrap(gauss_wrap(ch, sigma_along, 1), sigma_across, 0)


def row_mean_std(img: np.ndarray) -> float:
    lum = img @ LUMA if img.ndim == 3 else img
    return float(lum.mean(axis=1).std())


def deband_diffuse(rgb: np.ndarray) -> np.ndarray:
    lum = np.maximum(rgb @ LUMA, 1e-4)
    prof = np.maximum(row_profile(lum, SIGMA_ACROSS), 1e-3)
    ratio = (lum.mean() / prof) ** (1.0 - KEEP)
    # Keep the mean linear brightness, which the shader's lumDetail normalises by (meanCliff).
    target = (srgb_to_linear(rgb) @ LUMA).mean()
    for _ in range(4):
        ratio *= (target / (srgb_to_linear(rgb * ratio[..., None]) @ LUMA).mean()) ** (1.0 / 2.2)
    out = rgb * ratio[..., None]
    # Keep hue where a lifted pixel would clip: scale the whole pixel back under 1.
    peak = out.max(axis=2, keepdims=True)
    return out / np.maximum(peak, 1.0)


def deband_arm(arm: np.ndarray) -> np.ndarray:
    out = arm.copy()
    ao = np.maximum(arm[..., 0], 1e-4)
    prof = np.maximum(row_profile(ao, SIGMA_ACROSS), 1e-3)
    ratio = (ao.mean() / prof) ** (1.0 - KEEP)
    ratio *= ao.mean() / (ao * ratio).mean()
    out[..., 0] = np.clip(ao * ratio, 0.0, 1.0)
    return out


def deband_normal(nor: np.ndarray) -> np.ndarray:
    n = nor * 2.0 - 1.0
    ny = n[..., 1]
    mean = ny.mean()
    coherent = row_profile(ny, NOR_SIGMA_ACROSS, NOR_SIGMA_ALONG) - mean
    ny2 = mean + NOR_GAIN * (ny - mean - (1.0 - NOR_COHERENT_KEEP) * coherent)
    nx = n[..., 0]
    nz = np.sqrt(np.clip(1.0 - nx * nx - ny2 * ny2, 0.0, 1.0))
    # Where |(nx, ny)| would exceed 1 shrink both; never happens on this map but keeps the vector valid.
    lenxy = np.sqrt(nx * nx + ny2 * ny2)
    s = np.where(lenxy > 0.999, 0.999 / np.maximum(lenxy, 1e-6), 1.0)
    out = np.stack([nx * s, ny2 * s, nz], axis=-1)
    return out * 0.5 + 0.5


def load(path_or_bytes) -> tuple[np.ndarray, dict]:
    im = Image.open(path_or_bytes)
    meta = {k: im.info[k] for k in ('icc_profile', 'dpi', 'exif') if k in im.info}
    return np.asarray(im.convert('RGB')).astype(np.float64) / 255.0, meta


def save(arr: np.ndarray, path: Path, meta: dict) -> None:
    img = Image.fromarray(np.clip(np.round(arr * 255.0), 0, 255).astype(np.uint8), 'RGB')
    img.save(path, 'JPEG', quality=100, subsampling=2, optimize=True, **meta)


def read_inputs(rev: str | None) -> dict[str, tuple[np.ndarray, dict]]:
    out = {}
    for key, name in NAMES.items():
        if rev:
            blob = subprocess.run(['git', 'show', f'{rev}:{TEX_DIR / name}'], check=True, capture_output=True).stdout
            out[key] = load(io.BytesIO(blob))
        else:
            out[key] = load(TEX_DIR / name)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--from-rev', help='read the original jpgs from this git revision instead of public/textures')
    ap.add_argument('--out', default=str(TEX_DIR), help='output folder (default: public/textures, in place)')
    ap.add_argument('--check', action='store_true', help='only print the banding measures of the inputs')
    ap.add_argument('--force', action='store_true', help='process even if the diffuse already looks de-banded')
    args = ap.parse_args()

    inputs = read_inputs(args.from_rev)
    diff, arm, nor = inputs['diff'][0], inputs['arm'][0], inputs['nor'][0]
    std_in = row_mean_std(diff)
    print(f'diffuse row-mean luminance std {std_in:.4f}  AO {row_mean_std(arm[..., 0]):.4f}  '
          f'normal G {row_mean_std(nor[..., 1]):.4f}')
    if args.check:
        return 0
    if std_in < ALREADY_DONE_STD and not args.force:
        print(f'refusing: the diffuse is already de-banded (std {std_in:.4f} < {ALREADY_DONE_STD}). '
              'Run on the original files (--from-rev <commit>), or --force.', file=sys.stderr)
        return 1

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    results = {'diff': deband_diffuse(diff), 'arm': deband_arm(arm), 'nor': deband_normal(nor)}
    for key, arr in results.items():
        save(arr, out_dir / NAMES[key], inputs[key][1])

    # Measure what was written (decoded), not the float result.
    d2, _ = load(out_dir / NAMES['diff'])
    a2, _ = load(out_dir / NAMES['arm'])
    n2, _ = load(out_dir / NAMES['nor'])
    std_out = row_mean_std(d2)
    print(f'written to {out_dir}: diffuse std {std_out:.4f}  AO {row_mean_std(a2[..., 0]):.4f}  '
          f'normal G {row_mean_std(n2[..., 1]):.4f}')
    if std_out >= TARGET_STD:
        print(f'warning: diffuse std {std_out:.4f} is not under the {TARGET_STD} target', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
