import argparse
import sys

from llm_client import classify_methods


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd")

    classify_parser = sub.add_parser("classify", help="为方法添加 Source / Sink / Neutral 标签")
    classify_parser.add_argument("--input", required=True, help="输入：清洗后的 *.clean.json")
    classify_parser.add_argument("--output", required=True, help="输出：带 role 字段的 JSON")
    classify_parser.add_argument(
        "--model",
        help="覆盖默认模型名称；可用于在不同模型之间切换",
    )
    classify_parser.add_argument(
        "--max-concurrency",
        type=int,
        default=5,
        help="并发请求数，默认 5；设为 1 可回退到串行模式",
    )

    args = parser.parse_args()

    if args.cmd == "classify":
        classify_methods(
            args.input,
            args.output,
            args.model,
            max_concurrency=args.max_concurrency,
        )
        return 0

    parser.print_help()
    return 1


if __name__ == "__main__":
    sys.exit(main())
