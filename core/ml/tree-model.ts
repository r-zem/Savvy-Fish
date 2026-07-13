// Inference backends implement this one interface. Two are provided from the
// SAME trained model:
//   - TreeModel (here): reads LightGBM's JSON dump, evaluates the trees in pure
//     TS. Zero native deps -> runs in Node (the eval) and the browser.
//   - OnnxClassifier (platform/): loads model.onnx via onnxruntime-web in the
//     browser. Validated separately.

export interface Classifier {
  /**
   * @param features the 19 TS-computed features (core/lookalike/features.ts).
   * @param url      the raw URL, used ONLY by the char-CNN backend; the LightGBM
   *                 backends (TreeModel / OnnxClassifier) ignore it. Optional so
   *                 feature-only callers and implementations stay valid.
   */
  predict(features: number[], url?: string): Promise<number>;
  /**
   * Pre-sigmoid margin (logit). Optional: the pure-TS backends expose it so the
   * UI can rank a hit against the bench phishing distribution (P4 — the sigmoid
   * saturates at p≈1 past the deploy threshold, so the probability itself
   * carries no displayable information). ONNX backends may omit it (their graph
   * only outputs the probability); callers must degrade gracefully.
   */
  predictRaw?(features: number[], url?: string): Promise<number>;
}

interface TreeNode {
  leaf_value?: number;
  split_feature?: number;
  threshold?: number;
  decision_type?: string;
  default_left?: boolean;
  left_child?: TreeNode;
  right_child?: TreeNode;
}

export interface LightGbmDump {
  tree_info: { tree_structure: TreeNode }[];
}

/** Pure-TS evaluator for a LightGBM binary model dumped with dump_model(). */
export class TreeModel implements Classifier {
  private constructor(private readonly trees: TreeNode[]) {}

  static fromDump(dump: LightGbmDump): TreeModel {
    return new TreeModel(dump.tree_info.map((t) => t.tree_structure));
  }

  /** Raw margin = sum of leaf values (matches LightGBM raw_score). */
  rawMargin(x: number[]): number {
    let sum = 0;
    for (const tree of this.trees) sum += evalTree(tree, x);
    return sum;
  }

  async predict(x: number[]): Promise<number> {
    return 1 / (1 + Math.exp(-this.rawMargin(x)));
  }

  async predictRaw(x: number[]): Promise<number> {
    return this.rawMargin(x);
  }
}

function evalTree(root: TreeNode, x: number[]): number {
  let node = root;
  while (node.leaf_value === undefined) {
    const f = node.split_feature!;
    const v = x[f]!;
    // LightGBM numeric split: value <= threshold goes left.
    node = v <= (node.threshold as number) ? node.left_child! : node.right_child!;
  }
  return node.leaf_value;
}
