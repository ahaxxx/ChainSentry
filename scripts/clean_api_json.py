import argparse
import json
import os
import sys
from glob import glob


def resolve_api_dir(args: argparse.Namespace) -> str:
    if args.api_dir:
        return os.path.abspath(args.api_dir)
    env_dir = os.environ.get("PATCHFLOW_API_DIR")
    if env_dir:
        return os.path.abspath(env_dir)
    default_path = os.path.join(os.getcwd(), "data", "api_json")
    return os.path.abspath(default_path)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Clean API JSON files (remove <empty>, <operator>, unresolved signatures)",
    )
    parser.add_argument(
        "--api-dir",
        help="Directory containing exported API JSON files (defaults to data/api_json under current workspace).",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    api_dir = resolve_api_dir(args)

    if not os.path.isdir(api_dir):
        print(f"[clean_api_json] api_dir not found: {api_dir}")
        return 1

    inputs = [
        p for p in glob(os.path.join(api_dir, "*.json")) if not p.endswith(".clean.json")
    ]
    if not inputs:
        print("[clean_api_json] no input JSON found")
        return 0

    for in_path in sorted(inputs):
        name = os.path.basename(in_path)
        out_path = os.path.splitext(in_path)[0] + ".clean.json"
        try:
            with open(in_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, list):
                data = []
        except Exception:
            data = []
        kept_items = []
        for item in data:
            if not isinstance(item, dict):
                continue
            file_val = item.get("file", "")
            name_val = item.get("name", "")
            sig_val = item.get("signature", "")
            if file_val == "<empty>":
                continue
            if isinstance(name_val, str) and name_val.startswith("<operator>"):
                continue
            if isinstance(sig_val, str) and "<unresolvedSignature>" in sig_val:
                continue
            kept_items.append(item)
        removed = len(data) - len(kept_items)
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(kept_items, f, ensure_ascii=False)
        print(
            f"[clean_api_json] input: {name}  kept={len(kept_items)}  removed={removed}",
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
