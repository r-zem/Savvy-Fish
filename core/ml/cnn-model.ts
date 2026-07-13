// Pure-TS evaluator for the hybrid char-CNN, mirroring the PyTorch model in
// train/train_cnn.py. Same role as TreeModel for LightGBM: zero native deps, so
// it runs in the eval and as the browser's no-onnxruntime fallback, AND it
// doubles as a fidelity cross-check — test/cnn-model.test.ts asserts it agrees
// with the probabilities PyTorch produced at training time.
//
// It reads two artifacts:
//   cnn_model.json  — the layer weights (embedding, 3 conv1d, 2 dense).
//   cnn_meta.json   — feature standardization stats, the char vocab/length, and
//                     the conv architecture (so this file stays config-driven).
//
// The character encoding is the shared contract in char-encoding.ts — the exact
// same indices PyTorch saw at training. Feature standardization (x-mean)/std is
// applied here with the train-time stats, identically to OnnxCnnClassifier.
//
// Intermediates are kept in Float32Array: it is faster and, by rounding to
// float32 on every store, stays close to the float32 arithmetic of ONNX.

import type { Classifier } from "./tree-model.js";
import { encodeUrl } from "./char-encoding.js";

interface ConvSpec { out: number; k: number; pad: number; pool: number }

export interface CnnWeightsJson {
  embedding: number[][];
  convs: { weight: number[][][]; bias: number[] }[];
  fc1: { weight: number[][]; bias: number[] };
  fc2: { weight: number[][]; bias: number[] };
}

export interface CnnMetaJson {
  n_features: number;
  feat_mean: number[];
  feat_std: number[];
  max_url_len: number;
  embed_dim: number;
  conv_spec: ConvSpec[];
  fc_hidden: number;
  threshold?: number;
  /**
   * Per-severity operating points (popup setting), written by train/evaluate.py
   * alongside `threshold` (same lifecycle, recomputed at every retraining):
   * high = Renforcée (precision ≥ 0.97); medium AND low (Réduite) = the deploy
   * threshold above — the low mode is defined by the engine-side severity cap
   * alone (cf. ml-lookalike.ts). A mode may be absent if its precision target
   * was unreachable — the engine falls back to `threshold`.
   */
  thresholds?: { low?: number; medium?: number; high?: number };
  /**
   * Percentiles P1..P99 of the pre-sigmoid logit over the PHISHING test set,
   * written by train/evaluate.py alongside the threshold (recomputed at every
   * retraining, same lifecycle). Lets the UI say "stronger than N % of known
   * phishing" instead of the saturated probability.
   */
  logit_percentiles?: number[];
}

interface ConvLayer { spec: ConvSpec; inCh: number; weight: Float32Array; bias: Float32Array }

const relu = (x: number) => (x > 0 ? x : 0);
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export class CnnModel implements Classifier {
  // Ping-pong scratch buffers, reused across predict() calls so a bulk eval
  // does zero per-URL allocation. NOT reentrant — one prediction at a time
  // (true for the sequential eval loop and for one navigation in the browser).
  private readonly bufA: Float32Array;
  private readonly bufB: Float32Array;
  private readonly pooledVec: Float32Array;
  private readonly hBuf: Float32Array;

  private constructor(
    private readonly L: number,
    private readonly embedDim: number,
    private readonly embedding: Float32Array, // [vocab * embedDim], row-major
    private readonly convs: ConvLayer[],
    private readonly fc1w: Float32Array,
    private readonly fc1b: Float32Array,
    private readonly fc2w: Float32Array,
    private readonly fc2b: number,
    private readonly mean: Float32Array,
    private readonly std: Float32Array,
    private readonly nFeatures: number,
  ) {
    // Size the scratch to the largest [channels * length] any layer produces.
    let cells = embedDim * L;
    let maxCh = embedDim;
    let curLen = L;
    for (const { spec } of convs) {
      const outLen = curLen + 2 * spec.pad - (spec.k - 1);
      cells = Math.max(cells, spec.out * outLen);
      maxCh = Math.max(maxCh, spec.out);
      curLen = spec.pool > 1 ? Math.floor(outLen / spec.pool) : outLen;
    }
    this.bufA = new Float32Array(cells);
    this.bufB = new Float32Array(cells);
    this.pooledVec = new Float32Array(maxCh);
    this.hBuf = new Float32Array(this.fc1b.length);
  }

  static fromArtifacts(model: CnnWeightsJson, meta: CnnMetaJson): CnnModel {
    const embedDim = meta.embed_dim;
    const embedding = flat2(model.embedding);

    let inCh = embedDim;
    const convs: ConvLayer[] = model.convs.map((c, i) => {
      const spec = meta.conv_spec[i]!;
      const layer: ConvLayer = {
        spec,
        inCh,
        weight: flat3(c.weight), // [out][in][k] -> out*in*k
        bias: Float32Array.from(c.bias),
      };
      inCh = spec.out;
      return layer;
    });

    return new CnnModel(
      meta.max_url_len,
      embedDim,
      embedding,
      convs,
      flat2(model.fc1.weight),
      Float32Array.from(model.fc1.bias),
      flat2(model.fc2.weight), // [1][hidden] -> hidden
      model.fc2.bias[0]!,
      Float32Array.from(meta.feat_mean),
      Float32Array.from(meta.feat_std),
      meta.n_features,
    );
  }

  async predict(features: number[], url?: string): Promise<number> {
    return this.predictSync(features, url ?? "");
  }

  async predictRaw(features: number[], url?: string): Promise<number> {
    return this.logitSync(features, url ?? "");
  }

  predictSync(features: number[], url: string): number {
    return sigmoid(this.logitSync(features, url));
  }

  logitSync(features: number[], url: string): number {
    const L = this.L;
    // Ping-pong between the two scratch buffers; `cur` holds the live activation
    // laid out as [channel * length].
    let cur = this.bufA;
    let next = this.bufB;

    // --- input A: char embedding ---
    const idx = encodeUrl(url, L);
    let curCh = this.embedDim;
    let curLen = L;
    for (let t = 0; t < L; t++) {
      const row = idx[t]! * this.embedDim;
      for (let e = 0; e < this.embedDim; e++) cur[e * curLen + t] = this.embedding[row + e]!;
    }

    // --- conv stack: relu(conv1d(x)) then optional max-pool ---
    for (const layer of this.convs) {
      const { k, pad, pool, out } = layer.spec;
      const outLen = curLen + 2 * pad - (k - 1);
      const W = layer.weight;
      for (let oc = 0; oc < out; oc++) {
        const wOc = oc * curCh * k;
        const b = layer.bias[oc]!;
        const outBase = oc * outLen;
        for (let t = 0; t < outLen; t++) {
          // Hoist the same-padding bounds out of the MAC loop: only j in
          // [jLo, jHi) maps to a valid (non-padded) input position m = t+j-pad.
          const jLo = pad - t > 0 ? pad - t : 0;
          const jHiRaw = curLen + pad - t;
          const jHi = jHiRaw < k ? jHiRaw : k;
          let acc = b;
          for (let ic = 0; ic < curCh; ic++) {
            const wBase = wOc + ic * k;
            const cBase = ic * curLen + t - pad;
            for (let j = jLo; j < jHi; j++) acc += W[wBase + j]! * cur[cBase + j]!;
          }
          next[outBase + t] = relu(acc);
        }
      }
      [cur, next] = [next, cur];
      curCh = out;
      curLen = outLen;

      if (pool > 1) {
        const poolLen = Math.floor(curLen / pool);
        for (let c = 0; c < curCh; c++) {
          const inBase = c * curLen;
          const outBase = c * poolLen;
          for (let i = 0; i < poolLen; i++) {
            let mx = -Infinity;
            const start = inBase + i * pool;
            for (let j = 0; j < pool; j++) {
              const v = cur[start + j]!;
              if (v > mx) mx = v;
            }
            next[outBase + i] = mx;
          }
        }
        [cur, next] = [next, cur];
        curLen = poolLen;
      }
    }

    // --- global max pool over length -> [curCh] ---
    const pooled = this.pooledVec;
    for (let c = 0; c < curCh; c++) {
      const base = c * curLen;
      let mx = -Infinity;
      for (let t = 0; t < curLen; t++) {
        const v = cur[base + t]!;
        if (v > mx) mx = v;
      }
      pooled[c] = mx;
    }

    // --- input B: standardized features, concatenated after the conv channels ---
    const inDim = curCh + this.nFeatures;
    const fc1Hidden = this.fc1b.length;
    const h = this.hBuf;
    for (let o = 0; o < fc1Hidden; o++) {
      const wBase = o * inDim;
      let acc = this.fc1b[o]!;
      for (let i = 0; i < curCh; i++) acc += this.fc1w[wBase + i]! * pooled[i]!;
      for (let i = 0; i < this.nFeatures; i++) {
        const fStd = (features[i]! - this.mean[i]!) / this.std[i]!;
        acc += this.fc1w[wBase + curCh + i]! * fStd;
      }
      h[o] = relu(acc);
    }

    let logit = this.fc2b;
    for (let o = 0; o < fc1Hidden; o++) logit += this.fc2w[o]! * h[o]!;
    return logit;
  }
}

function flat2(a: number[][]): Float32Array {
  const rows = a.length;
  const cols = a[0]!.length;
  const out = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const row = a[r]!;
    for (let c = 0; c < cols; c++) out[r * cols + c] = row[c]!;
  }
  return out;
}

function flat3(a: number[][][]): Float32Array {
  const d0 = a.length;
  const d1 = a[0]!.length;
  const d2 = a[0]![0]!.length;
  const out = new Float32Array(d0 * d1 * d2);
  let p = 0;
  for (let i = 0; i < d0; i++)
    for (let j = 0; j < d1; j++) {
      const row = a[i]![j]!;
      for (let l = 0; l < d2; l++) out[p++] = row[l]!;
    }
  return out;
}
