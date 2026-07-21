/// <reference lib="webworker" />
import { analyze } from './analyze';

export interface AnalyzeRequest {
  samples: Float32Array;
  sampleRate: number;
}

self.onmessage = (event: MessageEvent<AnalyzeRequest>) => {
  const { samples, sampleRate } = event.data;
  self.postMessage(analyze(samples, sampleRate));
};
