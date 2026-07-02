#!/usr/bin/env python3
"""Character encoding for the hybrid CNN — Python MIRROR of core/ml/char-encoding.ts.

This must stay byte-for-byte identical to the TypeScript contract: same vocab,
same order, same reserved indices, same ASCII-only lowercasing, same fixed
length, same truncate-then-pad. train/train_cnn.py imports `encode_url` from
here to build the model input, and the TS side uses it at inference. The two are
cross-checked by test/cnn-encoding.test.ts against the reference vectors this
module emits (run it as a script).

If you change ANYTHING here, change core/ml/char-encoding.ts in the same commit
and regenerate the reference vectors, or train/serve silently disagree.

    python3 train/char_encoding.py        # -> train/artifacts/cnn_check_encoding.json
"""
import json
import os

# Reserved indices (must match char-encoding.ts).
PAD_INDEX = 0
UNK_INDEX = 1

# Fixed, ordered character vocabulary — identical to CHAR_VOCAB in the TS file.
#   a-z (26) | 0-9 (10) | -._~ (4) | :/?#[]@ (7) | !$&'()*+,;= (11) | % (1) = 59
CHAR_VOCAB = (
    "abcdefghijklmnopqrstuvwxyz"
    "0123456789"
    "-._~"
    ":/?#[]@"
    "!$&'()*+,;="
    "%"
)

VOCAB_SIZE = len(CHAR_VOCAB) + 2  # 61
MAX_URL_LEN = 128

_CHAR_TO_INDEX = {ch: i + 2 for i, ch in enumerate(CHAR_VOCAB)}


def _ascii_lower_char(ch: str) -> str:
    """ASCII-only lowercase (A-Z -> a-z). Mirrors asciiLowerChar in the TS file."""
    c = ord(ch)
    return chr(c + 32) if 65 <= c <= 90 else ch


def encode_url(url: str, length: int = MAX_URL_LEN) -> list[int]:
    """URL -> fixed-length list of vocab indices. Mirrors encodeUrl in the TS file."""
    out = [PAD_INDEX] * length
    n = min(len(url), length)
    for i in range(n):
        ch = _ascii_lower_char(url[i])
        out[i] = _CHAR_TO_INDEX.get(ch, UNK_INDEX)
    return out


# Control URLs that exercise every branch of the contract: plain domain,
# uppercase (ASCII lowercasing), punycode, full path+query (symbols + percent),
# unknown chars (space, Unicode -> UNK), and an over-length URL (truncation).
CONTROL_URLS = [
    "https://paypal.com",
    "HTTPS://PayPal.COM/Login",
    "https://xn--80ak6aa92e.com",
    "https://secure-login.example.co.uk/account?id=42&ref=a_b~c#top",
    "http://example.com/%2e%2e/path,with;sub!delims'($*+=)",
    "https://exämple.com/with space",                       # ä and space -> UNK
    "https://" + "a" * 300 + ".com",                        # truncation past L
    "ftp://files.example.org:21/pub/",
]


def main() -> None:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    art = os.path.join(root, "train", "artifacts")
    os.makedirs(art, exist_ok=True)
    out_path = os.path.join(art, "cnn_check_encoding.json")
    ref = {
        "vocab": CHAR_VOCAB,
        "vocab_size": VOCAB_SIZE,
        "max_url_len": MAX_URL_LEN,
        "pad_index": PAD_INDEX,
        "unk_index": UNK_INDEX,
        "vectors": [{"url": u, "indices": encode_url(u)} for u in CONTROL_URLS],
    }
    with open(out_path, "w") as f:
        json.dump(ref, f)
    print(f"  wrote {len(CONTROL_URLS)} reference encodings -> {out_path}")


if __name__ == "__main__":
    main()
