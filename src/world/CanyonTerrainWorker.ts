/// <reference lib="webworker" />
import type { CanyonCustomOptions } from './CanyonTheme';
import { CanyonTerrainPayload, computeCanyonTerrainPayload } from './CanyonTerrainKernel';

export interface TerrainWorkerRequest {
  reqId: number;
  seed: string;
  customOptions: CanyonCustomOptions;
  mobileLite?: boolean;
}

export interface TerrainWorkerProgressResponse {
  kind: 'progress';
  reqId: number;
  fraction: number;
  stage: string;
  detail?: string;
}

export interface TerrainWorkerDoneResponse {
  kind: 'done';
  reqId: number;
  payload: CanyonTerrainPayload;
}

/** The sculpt threw for this request; the main thread decides how to recover. */
export interface TerrainWorkerErrorResponse {
  kind: 'error';
  reqId: number;
  message: string;
}

export type TerrainWorkerResponse =
  | TerrainWorkerProgressResponse
  | TerrainWorkerDoneResponse
  | TerrainWorkerErrorResponse;

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = (ev: MessageEvent<TerrainWorkerRequest>) => {
  const { reqId, seed, customOptions, mobileLite } = ev.data;
  let lastPostedMs = 0;
  let lastStage = '';

  let payload: CanyonTerrainPayload;
  try {
    payload = computeCanyonTerrainPayload(
      seed,
      customOptions,
      undefined,
      Boolean(mobileLite),
      (fraction, stage, detail) => {
        const now = performance.now();
        if (stage !== lastStage || fraction >= 1 || now - lastPostedMs >= 32) {
          lastStage = stage;
          lastPostedMs = now;
          const progressMsg: TerrainWorkerProgressResponse = {
            kind: 'progress',
            reqId,
            fraction,
            stage,
            detail,
          };
          workerScope.postMessage(progressMsg);
        }
      }
    );
  } catch (err) {
    const errorMsg: TerrainWorkerErrorResponse = {
      kind: 'error',
      reqId,
      message: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(errorMsg);
    return;
  }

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
      ch.wallMetas.buffer,
      ch.bounce.buffer,
      ch.uvs.buffer,
      ch.indices.buffer
    );
  }

  const resp: TerrainWorkerDoneResponse = { kind: 'done', reqId, payload };
  workerScope.postMessage(resp, transfers);
};
