"""Pack one drawing as it was at each step of the re-creation, for the story page.

    python tools/web/pack_stages.py            # -> web/data/stages.bin, a few seconds

The traces in out/traces/ were redone several times. This takes the same drawing from the
commits below, so that the page can draw the real earlier attempts instead of imitating
them. In the pack, "content frame" k is step k of STEPS, from 1.

Needs numpy, node and the full git history.
"""
import argparse
import io
import json
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pack_traces  # noqa: E402  (before numpy: sets its thread count)
import numpy as np  # noqa: E402

DRAWING = 463
STEPS = [
    ("a3a9fe1^", "one free point per pixel column: zig-zags"),
    ("a3a9fe1", "smooth lines (#12)"),
    ("923dea7", "sharper lines (#20)"),
    ("66c0995", "colours, white and wisps (#19, #31)"),
    ("9d943cf", "gaps closed, rays and nets drawn (#32)"),
    ("4891ddd", "less glow on faint lines (#33)"),
    ("beb493c", "false brown taken out (#38)"),
]


def git_file(commit, path):
    return subprocess.run(["git", "show", f"{commit}:{path}"], cwd=pack_traces.ROOT, check=True, capture_output=True).stdout


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--drawing", type=int, default=DRAWING, help="content frame (odd)")
    ap.add_argument("--out", default=os.path.join(pack_traces.ROOT, "web", "data", "stages.bin"))
    args = ap.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        for k, (commit, _) in enumerate(STEPS, 1):
            look = {"glow_b": 0, "contrast": 1, **json.loads(git_file(commit, "out/traces/look.json"))}
            d = dict(np.load(io.BytesIO(git_file(commit, f"out/traces/c{args.drawing:04d}.npz"))))
            info = json.loads(str(d["info"]))
            look = {**look, **info.get("look", {})}
            top = max(1.0, float(d["haze"].max()) / 8)      # the first fit's haze is past the pack's range
            d["haze"] = d["haze"] / top
            info.update(c=k, look={**look, "haze_rgb": [v * top for v in look["haze_rgb"]]})
            d["info"] = np.array(json.dumps(info))
            np.savez(os.path.join(tmp, f"c{k:04d}.npz"), **d)
        with open(os.path.join(tmp, "look.json"), "w") as f:
            json.dump(look, f)
        subprocess.run([sys.executable, os.path.join(pack_traces.ROOT, "tools", "web", "pack_traces.py"), "--traces", tmp, "--out", args.out], check=True)


if __name__ == "__main__":
    main()
