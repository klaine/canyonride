import * as THREE from 'three';

function seededHash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Generates paired diffuse + bump + roughness CanvasTextures for high-detail character, bike, weapon & prop surfaces.
 */
export interface PairedPBRTextures {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap?: THREE.CanvasTexture;
}

export function createMotoGraphicsTexture(): PairedPBRTextures {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  // Rich factory KTM/desert-rally burnt orange base with subtle vertical shading
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#ec6222');
  grad.addColorStop(0.62, '#d14c16');
  grad.addColorStop(1, '#98431f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Sharp factory racing graphics (bone cream + matte graphite + gold pinstripe)
  ctx.fillStyle = '#f3ead8';
  ctx.beginPath();
  ctx.moveTo(0, 80);
  ctx.lineTo(size, 32);
  ctx.lineTo(size, 70);
  ctx.lineTo(0, 118);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#1f2126';
  ctx.beginPath();
  ctx.moveTo(0, 122);
  ctx.lineTo(size, 74);
  ctx.lineTo(size, 98);
  ctx.lineTo(0, 146);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#e8a838';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, 77);
  ctx.lineTo(size, 29);
  ctx.stroke();

  // Molded louver vents & panel seam lines in bump map
  bCtx.strokeStyle = '#383838';
  bCtx.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    bCtx.beginPath();
    bCtx.moveTo(32 + i * 18, 152);
    bCtx.lineTo(52 + i * 18, 198);
    bCtx.stroke();
    ctx.strokeStyle = 'rgba(20, 14, 10, 0.45)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(32 + i * 18, 152);
    ctx.lineTo(52 + i * 18, 198);
    ctx.stroke();
  }

  // Canyon dust splatter & desert brush scuff marks
  for (let i = 0; i < 220; i++) {
    const x = seededHash(i * 1.3 + 4) * size;
    const y = 128 + seededHash(i * 2.1 + 9) * 128;
    const r = 1.0 + seededHash(i * 3.7) * 3.6;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(178, 120, 76, 0.24)' : 'rgba(54, 34, 20, 0.18)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    bCtx.fillStyle = 'rgba(165, 165, 165, 0.25)';
    bCtx.fillRect(x, y, r, r);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.needsUpdate = true;
  return { map, bumpMap };
}

export function createNumberPlateTexture(numStr = '42'): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#ece2cc';
  ctx.fillRect(0, 0, size, size);

  // Dark border outline
  ctx.strokeStyle = '#1f2024';
  ctx.lineWidth = 14;
  ctx.strokeRect(12, 12, size - 24, size - 24);

  // Subtle top orange sponsor band
  ctx.fillStyle = '#d9531e';
  ctx.fillRect(20, 20, size - 40, 34);

  // Bold enduro race number
  ctx.fillStyle = '#1c1b1e';
  ctx.font = 'bold 138px Impact, Arial Black, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(numStr, size * 0.5, size * 0.60);

  // Dust specks
  for (let i = 0; i < 120; i++) {
    ctx.fillStyle = 'rgba(130, 86, 52, 0.18)';
    ctx.fillRect(seededHash(i * 5.1) * size, seededHash(i * 9.3) * size, 3, 3);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createKnobbyTirePBR(): PairedPBRTextures {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctxD = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const ctxB = cBump.getContext('2d')!;

  // Dusty canyon clay packed into rubber grooves
  ctxD.fillStyle = '#473324';
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#222222';
  ctxB.fillRect(0, 0, size, size);

  // Aggressive staggered motocross knob blocks with angled shoulder paddles
  for (let row = 0; row < 12; row++) {
    const y = row * (size / 12);
    const shift = (row % 2) * 32;
    for (let col = 0; col < 4; col++) {
      const x = (col * 64 + shift) % size;
      ctxD.fillStyle = '#17171a';
      ctxD.fillRect(x + 6, y + 3, 38, 14);
      // Slight worn charcoal crown highlights on knob tops
      ctxD.fillStyle = '#29292e';
      ctxD.fillRect(x + 10, y + 5, 30, 8);

      ctxB.fillStyle = '#f2f2f2';
      ctxB.fillRect(x + 6, y + 3, 38, 14);
    }
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(9, 2);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(9, 2);
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}

export function createLeatherPBR(baseHex = '#663c24', accentHex = '#c88d42'): PairedPBRTextures {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Organic pebble leather grain + weathered creases + canyon dust patina
  for (let i = 0; i < 1600; i++) {
    const x = seededHash(i * 3.1 + 1) * size;
    const y = seededHash(i * 7.3 + 5) * size;
    const w = 2 + seededHash(i * 1.9) * 3;
    const light = i % 3 === 0;
    ctx.fillStyle = light ? 'rgba(195, 142, 98, 0.11)' : 'rgba(18, 10, 6, 0.15)';
    ctx.fillRect(x, y, w, w * 0.8);
    bCtx.fillStyle = light ? 'rgba(200, 200, 200, 0.28)' : 'rgba(60, 60, 60, 0.28)';
    bCtx.fillRect(x, y, w, w * 0.8);
  }

  // Moto jacket stitched yoke, central spine seam & brass accent stripe
  ctx.fillStyle = accentHex;
  ctx.globalAlpha = 0.34;
  ctx.fillRect(16, 66, size - 32, 16);
  ctx.globalAlpha = 1.0;

  ctx.strokeStyle = 'rgba(22, 12, 7, 0.65)';
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, size - 36, size - 36);
  ctx.beginPath();
  ctx.moveTo(18, 86);
  ctx.lineTo(size - 18, 86);
  ctx.moveTo(size * 0.5, 86);
  ctx.lineTo(size * 0.5, size - 18);
  ctx.stroke();

  // Dashed contrast saddle stitching
  ctx.strokeStyle = 'rgba(226, 192, 134, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(22, 91);
  ctx.lineTo(size - 22, 91);
  ctx.moveTo(size * 0.5 - 5, 92);
  ctx.lineTo(size * 0.5 - 5, size - 22);
  ctx.stroke();
  ctx.setLineDash([]);

  bCtx.strokeStyle = '#252525';
  bCtx.lineWidth = 4;
  bCtx.strokeRect(18, 18, size - 36, size - 36);
  bCtx.beginPath();
  bCtx.moveTo(18, 86);
  bCtx.lineTo(size - 18, 86);
  bCtx.stroke();

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.needsUpdate = true;
  return { map, bumpMap };
}

export function createFabricWeavePBR(
  baseHex: string,
  dustHex = 'rgba(176, 126, 86, 0.22)'
): PairedPBRTextures {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Subtle woven twill canvas/denim crosshatch
  for (let y = 0; y < size; y += 4) {
    ctx.fillStyle = y % 8 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(0, y, size, 2);
    bCtx.fillStyle = y % 8 === 0 ? '#969696' : '#6c6c6c';
    bCtx.fillRect(0, y, size, 2);
  }
  for (let x = 0; x < size; x += 4) {
    ctx.fillStyle = x % 8 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(x, 0, 2, size);
  }

  // Lower-hem canyon dust weathering gradient
  const dustGrad = ctx.createLinearGradient(0, size * 0.55, 0, size);
  dustGrad.addColorStop(0, 'rgba(0,0,0,0)');
  dustGrad.addColorStop(1, dustHex);
  ctx.fillStyle = dustGrad;
  ctx.fillRect(0, size * 0.55, size, size * 0.45);

  // Vertical fabric folds
  for (let i = 0; i < 6; i++) {
    const fx = 22 + i * 42;
    const foldGrad = ctx.createLinearGradient(fx - 14, 0, fx + 14, 0);
    foldGrad.addColorStop(0, 'rgba(0,0,0,0)');
    foldGrad.addColorStop(0.5, 'rgba(0,0,0,0.14)');
    foldGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = foldGrad;
    ctx.fillRect(fx - 14, 0, 28, size);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;
  return { map, bumpMap };
}

export function createWalnutGripPBR(): PairedPBRTextures {
  const size = 128;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = '#5c2e16';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Rich walnut grain lines
  for (let y = 0; y < size; y += 2) {
    const v = Math.sin(y * 0.25) * 0.5 + 0.5;
    ctx.fillStyle = v > 0.5 ? 'rgba(130, 68, 34, 0.28)' : 'rgba(28, 12, 6, 0.30)';
    ctx.fillRect(0, y, size, 2);
  }

  // Fine diamond checkering in grip center
  bCtx.strokeStyle = '#303030';
  bCtx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(22, 10, 5, 0.38)';
  ctx.lineWidth = 1.2;
  for (let i = -size; i < size * 2; i += 10) {
    bCtx.beginPath();
    bCtx.moveTo(i, 0);
    bCtx.lineTo(i + size, size);
    bCtx.moveTo(i, size);
    bCtx.lineTo(i + size, 0);
    bCtx.stroke();
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.moveTo(i, size);
    ctx.lineTo(i + size, 0);
    ctx.stroke();
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.needsUpdate = true;
  return { map, bumpMap };
}

export function createBrushedSteelPBR(baseHex = '#383d46'): PairedPBRTextures {
  const size = 128;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 240; i++) {
    const y = seededHash(i * 4.7) * size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(220, 232, 245, 0.09)' : 'rgba(10, 12, 16, 0.14)';
    ctx.fillRect(0, y, size, 1.5);
    bCtx.fillStyle = i % 2 === 0 ? '#969696' : '#686868';
    bCtx.fillRect(0, y, size, 1.5);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;
  return { map, bumpMap };
}

/**
 * Corrugated, weathered red frontier fuel drum texture with yellow hazard band,
 * black chevron warning stripe, chipped rust edges & desert dust coat.
 */
export function createExplosiveBarrelPBR(): PairedPBRTextures {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  // Sun-faded industrial crimson drum paint
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#9e261a');
  grad.addColorStop(0.5, '#b82d1e');
  grad.addColorStop(1, '#7a2016');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Center hazard yellow-ochre band + warning diamond
  ctx.fillStyle = '#dfa32e';
  ctx.fillRect(0, 96, size, 64);

  // Diagonal black caution stripes at edges of hazard band
  ctx.fillStyle = '#1f1c1a';
  ctx.fillRect(0, 92, size, 6);
  ctx.fillRect(0, 158, size, 6);
  for (let x = -32; x < size + 32; x += 28) {
    ctx.beginPath();
    ctx.moveTo(x, 98);
    ctx.lineTo(x + 12, 98);
    ctx.lineTo(x + 4, 110);
    ctx.lineTo(x - 8, 110);
    ctx.closePath();
    ctx.fill();
  }

  // Bold stenciled flame/danger icon in middle of hazard band (repeated twice around cylinder)
  for (const cx of [64, 192]) {
    ctx.fillStyle = '#1e1916';
    ctx.beginPath();
    ctx.moveTo(cx, 113);
    ctx.lineTo(cx + 16, 134);
    ctx.lineTo(cx, 154);
    ctx.lineTo(cx - 16, 134);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#e54720';
    ctx.beginPath();
    ctx.moveTo(cx, 120);
    ctx.lineTo(cx + 9, 134);
    ctx.lineTo(cx, 147);
    ctx.lineTo(cx - 9, 134);
    ctx.closePath();
    ctx.fill();
  }

  // Rolled steel hoop ribs in diffuse & bump
  for (const ry of [12, 82, 174, 244]) {
    const ribGrad = ctx.createLinearGradient(0, ry - 6, 0, ry + 6);
    ribGrad.addColorStop(0, 'rgba(20,10,8,0.45)');
    ribGrad.addColorStop(0.5, 'rgba(255,215,190,0.22)');
    ribGrad.addColorStop(1, 'rgba(20,10,8,0.45)');
    ctx.fillStyle = ribGrad;
    ctx.fillRect(0, ry - 6, size, 12);

    bCtx.fillStyle = '#e2e2e2';
    bCtx.fillRect(0, ry - 4, size, 8);
  }

  // Chipped rust spots, paint scratches & canyon dust along base
  for (let i = 0; i < 360; i++) {
    const x = seededHash(i * 4.3 + 2) * size;
    const y = seededHash(i * 6.7 + 11) * size;
    const r = 1.2 + seededHash(i * 2.9) * 4.2;
    const isRust = i % 3 !== 0;
    ctx.fillStyle = isRust ? 'rgba(72, 34, 18, 0.36)' : 'rgba(166, 120, 82, 0.22)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (isRust) {
      bCtx.fillStyle = 'rgba(55, 55, 55, 0.4)';
      bCtx.fillRect(x, y, r, r);
    }
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;
  return { map, bumpMap };
}
