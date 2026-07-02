import type { Classifier } from "../../core/ml/tree-model.js";

// Browser inference backend: loads model.onnx and runs it with onnxruntime-web
// (in an offscreen document on Chrome). Implements the same Classifier interface
// as the pure-TS TreeModel, so the engine code is identical either way.
//
// `onnxruntime-web` is an optional runtime dependency of the extension build, not
// of core/ or the eval — the import is dynamic and resolved at runtime so the
// project typechecks and the eval runs without it installed.

export class OnnxClassifier implements Classifier {
  private session: unknown;
  private ort: any;

  private constructor(ort: any, session: unknown) {
    this.ort = ort;
    this.session = session;
  }

  /** Load from a URL (e.g. the packaged model.onnx) or raw bytes. */
  static async load(model: string | Uint8Array): Promise<OnnxClassifier> {
    const moduleName = "onnxruntime-web";
    const ort: any = await import(moduleName);
    const session = await ort.InferenceSession.create(model);
    return new OnnxClassifier(ort, session);
  }

  async predict(features: number[]): Promise<number> {
    const tensor = new this.ort.Tensor("float32", Float32Array.from(features), [1, features.length]);
    const out = await (this.session as any).run({ input: tensor });
    // LightGBM ONNX (zipmap=false) outputs [label, probabilities]; take P(class=1).
    const probs = out.probabilities ?? out[Object.keys(out)[1]!];
    const data = probs.data as Float32Array;
    return data.length >= 2 ? data[1]! : data[0]!;
  }
}
