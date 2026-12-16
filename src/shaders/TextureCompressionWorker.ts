/// <reference lib="webworker" />

export interface TextureWorkerRequest {
  id: number;
  url: string;
  packBlueChannelUrl?: string;
  compressBc1: boolean;
  maxDimension?: number;
}

export interface Bc1MipLevel {
  data: Uint8Array;
  width: number;
  height: number;
}

export type TextureWorkerResponse =
  | {
      id: number;
      kind: 'bc1';
      width: number;
      height: number;
      mipmaps: Bc1MipLevel[];
    }
  | {
      id: number;
      kind: 'bitmap';
      bitmap: ImageBitmap;
    }
  | {
      id: number;
      kind: 'error';
      message: string;
    };

function packRgb565(r: number, g: number, b: number): number {
  const r5 = (r * 31 + 127) / 255 | 0;
  const g6 = (g * 63 + 127) / 255 | 0;
  const b5 = (b * 31 + 127) / 255 | 0;
  return (r5 << 11) | (g6 << 5) | b5;
}

/**
 * Fast, high-quality 4x4 S3TC BC1/DXT1 block encoder with 1/16th inset bounding-box endpoints
 * (4 bits/pixel = ~8x lower GPU VRAM than RGBA8, running 100% off the main UI thread).
 */
function encodeRgbaToBc1(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  const blocksX = Math.max(1, (width + 3) >> 2);
  const blocksY = Math.max(1, (height + 3) >> 2);
  const out = new Uint8Array(blocksX * blocksY * 8);
  const pxR = new Int32Array(16);
  const pxG = new Int32Array(16);
  const pxB = new Int32Array(16);
  const palR = new Int32Array(4);
  const palG = new Int32Array(4);
  const palB = new Int32Array(4);

  let dst = 0;
  for (let by = 0; by < blocksY; by++) {
    const yBase = by << 2;
    for (let bx = 0; bx < blocksX; bx++) {
      const xBase = bx << 2;
      let minR = 255, minG = 255, minB = 255;
      let maxR = 0, maxG = 0, maxB = 0;

      for (let py = 0; py < 4; py++) {
        const yy = yBase + py < height ? yBase + py : height - 1;
        const rowOff = yy * width;
        for (let px = 0; px < 4; px++) {
          const xx = xBase + px < width ? xBase + px : width - 1;
          const p4 = (rowOff + xx) << 2;
          const r = rgba[p4];
          const g = rgba[p4 + 1];
          const b = rgba[p4 + 2];
          const k = (py << 2) | px;
          pxR[k] = r;
          pxG[k] = g;
          pxB[k] = b;
          if (r < minR) minR = r;
          if (g < minG) minG = g;
          if (b < minB) minB = b;
          if (r > maxR) maxR = r;
          if (g > maxG) maxG = g;
          if (b > maxB) maxB = b;
        }
      }

      // 1/16th bounding-box inset reduces outlier skew on micro-grained rock/sand blocks
      const inR = (maxR - minR) >> 4;
      const inG = (maxG - minG) >> 4;
      const inB = (maxB - minB) >> 4;
      minR = Math.min(255, minR + inR);
      minG = Math.min(255, minG + inG);
      minB = Math.min(255, minB + inB);
      maxR = Math.max(0, maxR - inR);
      maxG = Math.max(0, maxG - inG);
      maxB = Math.max(0, maxB - inB);

      let c0 = packRgb565(maxR, maxG, maxB);
      let c1 = packRgb565(minR, minG, minB);
      if (c0 < c1) {
        const tmp = c0;
        c0 = c1;
        c1 = tmp;
      }

      out[dst] = c0 & 0xff;
      out[dst + 1] = (c0 >>> 8) & 0xff;
      out[dst + 2] = c1 & 0xff;
      out[dst + 3] = (c1 >>> 8) & 0xff;

      if (c0 === c1) {
        out[dst + 4] = 0;
        out[dst + 5] = 0;
        out[dst + 6] = 0;
        out[dst + 7] = 0;
        dst += 8;
        continue;
      }

      const r0 = ((c0 >>> 11) & 31) * 255 / 31 | 0;
      const g0 = ((c0 >>> 5) & 63) * 255 / 63 | 0;
      const b0 = (c0 & 31) * 255 / 31 | 0;
      const r1 = ((c1 >>> 11) & 31) * 255 / 31 | 0;
      const g1 = ((c1 >>> 5) & 63) * 255 / 63 | 0;
      const b1 = (c1 & 31) * 255 / 31 | 0;

      palR[0] = r0; palG[0] = g0; palB[0] = b0;
      palR[1] = r1; palG[1] = g1; palB[1] = b1;
      palR[2] = (2 * r0 + r1 + 1) / 3 | 0;
      palG[2] = (2 * g0 + g1 + 1) / 3 | 0;
      palB[2] = (2 * b0 + b1 + 1) / 3 | 0;
      palR[3] = (r0 + 2 * r1 + 1) / 3 | 0;
      palG[3] = (g0 + 2 * g1 + 1) / 3 | 0;
      palB[3] = (b0 + 2 * b1 + 1) / 3 | 0;

      let indices = 0;
      for (let k = 0; k < 16; k++) {
        const r = pxR[k];
        const g = pxG[k];
        const b = pxB[k];
        let bestIdx = 0;
        let bestErr = 1e9;
        for (let p = 0; p < 4; p++) {
          const dr = r - palR[p];
          const dg = g - palG[p];
          const db = b - palB[p];
          const err = dr * dr + (dg * dg << 1) + db * db;
          if (err < bestErr) {
            bestErr = err;
            bestIdx = p;
          }
        }
        indices |= bestIdx << (k << 1);
      }

      out[dst + 4] = indices & 0xff;
      out[dst + 5] = (indices >>> 8) & 0xff;
      out[dst + 6] = (indices >>> 16) & 0xff;
      out[dst + 7] = (indices >>> 24) & 0xff;
      dst += 8;
    }
  }
  return out;
}

function downsample2xRgba(src: Uint8ClampedArray | Uint8Array, srcW: number, srcH: number): Uint8Array {
  const dstW = Math.max(1, srcW >> 1);
  const dstH = Math.max(1, srcH >> 1);
  const dst = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const y0 = Math.min(srcH - 1, y << 1);
    const y1 = Math.min(srcH - 1, y0 + 1);
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.min(srcW - 1, x << 1);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const p00 = (y0 * srcW + x0) << 2;
      const p10 = (y0 * srcW + x1) << 2;
      const p01 = (y1 * srcW + x0) << 2;
      const p11 = (y1 * srcW + x1) << 2;
      const d4 = (y * dstW + x) << 2;
      dst[d4] = (src[p00] + src[p10] + src[p01] + src[p11] + 2) >> 2;
      dst[d4 + 1] = (src[p00 + 1] + src[p10 + 1] + src[p01 + 1] + src[p11 + 1] + 2) >> 2;
      dst[d4 + 2] = (src[p00 + 2] + src[p10 + 2] + src[p01 + 2] + src[p11 + 2] + 2) >> 2;
      dst[d4 + 3] = 255;
    }
  }
  return dst;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = async (ev: MessageEvent<TextureWorkerRequest>) => {
  const { id, url, packBlueChannelUrl, compressBc1, maxDimension } = ev.data;
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const decodeOpts: ImageBitmapOptions = {
      imageOrientation: 'flipY',
      premultiplyAlpha: 'none',
    };
    if (maxDimension && maxDimension > 0) {
      decodeOpts.resizeWidth = maxDimension;
      decodeOpts.resizeHeight = maxDimension;
      decodeOpts.resizeQuality = 'medium';
    }
    // Flip Y (and optionally downscale for mobile VRAM budget) during off-thread decode!
    let bitmap = await createImageBitmap(blob, decodeOpts);
    if (
      maxDimension &&
      maxDimension > 0 &&
      (bitmap.width > maxDimension || bitmap.height > maxDimension) &&
      typeof OffscreenCanvas !== 'undefined'
    ) {
      const targetW = Math.min(bitmap.width, maxDimension);
      const targetH = Math.min(bitmap.height, maxDimension);
      const scaleCanvas = new OffscreenCanvas(targetW, targetH);
      const sCtx = scaleCanvas.getContext('2d');
      if (sCtx) {
        sCtx.drawImage(bitmap, 0, 0, targetW, targetH);
        bitmap.close();
        bitmap = scaleCanvas.transferToImageBitmap();
      }
    }

    if (!compressBc1 && !packBlueChannelUrl) {
      const msg: TextureWorkerResponse = { id, kind: 'bitmap', bitmap };
      workerScope.postMessage(msg, [bitmap]);
      return;
    }

    if (typeof OffscreenCanvas === 'undefined') {
      const msg: TextureWorkerResponse = { id, kind: 'bitmap', bitmap };
      workerScope.postMessage(msg, [bitmap]);
      return;
    }

    const w0 = bitmap.width;
    const h0 = bitmap.height;
    const canvas = new OffscreenCanvas(w0, h0);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      const msg: TextureWorkerResponse = { id, kind: 'bitmap', bitmap };
      workerScope.postMessage(msg, [bitmap]);
      return;
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const baseImgData = ctx.getImageData(0, 0, w0, h0);
    let curPixels: Uint8ClampedArray | Uint8Array = baseImgData.data;

    // Optional channel packing: merge secondary grayscale map (e.g. cliff_side_disp_1k) into Blue channel of ARM!
    if (packBlueChannelUrl) {
      try {
        const bResp = await fetch(packBlueChannelUrl);
        if (bResp.ok) {
          const bBlob = await bResp.blob();
          const bBmp = await createImageBitmap(bBlob, {
            imageOrientation: 'flipY',
            premultiplyAlpha: 'none',
          });
          const bCanvas = new OffscreenCanvas(w0, h0);
          const bCtx = bCanvas.getContext('2d', { willReadFrequently: true });
          if (bCtx) {
            bCtx.drawImage(bBmp, 0, 0, w0, h0);
            const bData = bCtx.getImageData(0, 0, w0, h0).data;
            for (let p = 0; p < curPixels.length; p += 4) {
              curPixels[p + 2] = bData[p];
            }
          }
          bBmp.close();
        }
      } catch {
        // Keep default blue channel if optional secondary map fails
      }

      if (!compressBc1) {
        ctx.putImageData(baseImgData, 0, 0);
        const packedBmp = canvas.transferToImageBitmap();
        const msg: TextureWorkerResponse = { id, kind: 'bitmap', bitmap: packedBmp };
        workerScope.postMessage(msg, [packedBmp]);
        return;
      }
    }
    let curW = w0;
    let curH = h0;
    const mipmaps: Bc1MipLevel[] = [];
    const transfers: Transferable[] = [];

    while (true) {
      const encoded = encodeRgbaToBc1(curPixels, curW, curH);
      mipmaps.push({ data: encoded, width: curW, height: curH });
      transfers.push(encoded.buffer);
      if (curW === 1 && curH === 1) break;
      curPixels = downsample2xRgba(curPixels, curW, curH);
      curW = Math.max(1, curW >> 1);
      curH = Math.max(1, curH >> 1);
    }

    const msg: TextureWorkerResponse = {
      id,
      kind: 'bc1',
      width: w0,
      height: h0,
      mipmaps,
    };
    workerScope.postMessage(msg, transfers);
  } catch (err) {
    const msg: TextureWorkerResponse = {
      id,
      kind: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(msg);
  }
};
