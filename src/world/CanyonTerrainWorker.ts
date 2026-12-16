/// <reference lib="webworker" />
import type { CanyonCustomOptions } from './CanyonTheme';
import { CanyonTerrainPayload, computeCanyonTerrainPayload } from './CanyonTerrainKernel';

export interface TerrainWorkerRequest {
  reqId: number;
  seed: string;
  customOptions: CanyonCustomOptions;
}

export interface TerrainWorkerResponse {
  reqId: number;
  payload: CanyonTerrainPayload;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = (ev: MessageEvent<TerrainWorkerRequest>) => {
  const { reqId, seed, customOptions } = ev.data;
  const payload = computeCanyonTerrainPayload(seed, customOptions);

  const transfers: Transferable[] = [
    payload.demGrid.dem.buffer,
    payload.probeData.halfRgba.buffer,
  ];
  for (let i = 0; i < payload.chunks.length; i++) {
    const ch = payload.chunks[i];
    transfers.push(
      ch.positions.buffer,
      ch.normals.buffer,
      ch.trailInfos.buffer,
      ch.geoMetas.buffer,
      ch.uvs.buffer,
      ch.indices.buffer
    );
  }

  const resp: TerrainWorkerResponse = { reqId, payload };
  workerScope.postMessage(resp, transfers);
};
