import type { Classifier } from "../../core/ml/tree-model.js";
import { encodeUrl } from "../../core/ml/char-encoding.js";

// Browser inference backend for the hybrid char-CNN: loads model_cnn.onnx and
// runs it with onnxruntime-web, implementing the same Classifier interface as
// the LightGBM OnnxClassifier and the pure-TS CnnModel — so the engine code is
// identical whatever backend is wired in.
//
// Like onnx-classifier.ts, `onnxruntime-web` is an optional runtime dependency:
// the import is dynamic so the project typechecks and the eval runs without it.
//
// The model has two inputs: `char_input` (int32 [1, L], the URL char indices
// from the shared char-encoding contract) and `feat_input` (float32 [1, F], the
// 19 TS features standardized with the train-time mean/std). The graph outputs
// the phishing probability directly (sigmoid baked into the export).

export interface CnnStandardization {
  feat_mean: number[];
  feat_std: number[];
  max_url_len: number;
}

export class OnnxCnnClassifier implements Classifier {
  private constructor(
    private readonly ort: any,
    private readonly session: unknown,
    private readonly mean: Float32Array,
    private readonly std: Float32Array,
    private readonly len: number,
  ) {}

  /** Load from a URL (e.g. the packaged model_cnn.onnx) or raw bytes, plus the
   *  standardization stats and sequence length from cnn_meta.json. */
  static async load(model: string | Uint8Array, meta: CnnStandardization): Promise<OnnxCnnClassifier> {
    const moduleName = "onnxruntime-web";
    const ort: any = await import(moduleName);
    const session = await ort.InferenceSession.create(model);
    return new OnnxCnnClassifier(
      ort,
      session,
      Float32Array.from(meta.feat_mean),
      Float32Array.from(meta.feat_std),
      meta.max_url_len,
    );
  }

  async predict(features: number[], url?: string): Promise<number> {
    const feat = new Float32Array(features.length);
    for (let i = 0; i < features.length; i++) feat[i] = (features[i]! - this.mean[i]!) / this.std[i]!;

    const chars = Int32Array.from(encodeUrl(url ?? "", this.len));

    const charTensor = new this.ort.Tensor("int32", chars, [1, this.len]);
    const featTensor = new this.ort.Tensor("float32", feat, [1, features.length]);
    const out = await (this.session as any).run({ char_input: charTensor, feat_input: featTensor });
    const prob = out.prob ?? out[Object.keys(out)[0]!];
    return (prob.data as Float32Array)[0]!;
  }
}
