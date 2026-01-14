from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
from typing import Any, Dict, Iterable, List, Sequence

DANGEROUS_SINK_KEYWORDS = (
    "write",
    "getoutputstream",
    "renameto",
    "delete",
    "readobject",
    "writeobject",
    "exec",
    "openstream",
)
USER_CONTROLLED_TERMS = ("param", "params", "item", "iter", "filename", "header")
INTERNAL_SOURCES = {"this", "ctx", '"name"', '"boundary"', "this.request"}
REQUEST_TERMS = ("request", "header", "cookie", "param", "ctx", "context", "http")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Filter and deduplicate flow-level vulnerability reports."
    )
    parser.add_argument(
        "inputs",
        nargs="+",
        type=Path,
        help="Paths to report JSON files produced by the LLM analysis pipeline",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("data/final"),
        help="Directory where final clustered reports are written",
    )
    return parser.parse_args()


def load_flows(path: Path) -> List[Dict[str, Any]]:
    with path.expanduser().resolve().open("r", encoding="utf-8") as handle:
        data = json.load(handle)

    if isinstance(data, list):
        entries = data
    elif isinstance(data, dict) and isinstance(data.get("vulnerabilities"), list):
        entries = []
        for vuln in data.get("vulnerabilities", []):
            flows = vuln.get("flows", [])
            if isinstance(flows, list):
                entries.extend(flows)
    else:
        raise ValueError(f"Unsupported JSON structure in {path}")

    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ValueError(f"Entry #{idx} in {path} is not an object")
    return entries


def sink_matches_dangerous(value: str | None) -> bool:
    if not value:
        return False
    value_lower = value.lower()
    return any(keyword in value_lower for keyword in DANGEROUS_SINK_KEYWORDS)


def clean_path_contains_terms(clean_path: Sequence[Any], terms: Iterable[str]) -> bool:
    for node in clean_path:
        if not isinstance(node, str):
            continue
        node_lower = node.lower()
        for term in terms:
            if term in node_lower:
                return True
    return False


def filter_flows(flows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    filtered: List[Dict[str, Any]] = []
    for flow in flows:
        analysis = flow.get("analysis") or {}
        if analysis.get("hasVulnerability") is not True:
            continue

        src = str(flow.get("src", "")).strip()
        if (
            src in INTERNAL_SOURCES
            and analysis.get("vulnerabilityType") == "None"
        ):
            continue

        sink = str(flow.get("sink", "")).strip()
        if not sink_matches_dangerous(sink):
            continue

        clean_path = flow.get("cleanPath") or []
        if not isinstance(clean_path, list):
            clean_path = []

        has_dangerous_in_path = clean_path_contains_terms(
            clean_path, DANGEROUS_SINK_KEYWORDS
        )
        if len(clean_path) <= 2 and not has_dangerous_in_path:
            continue

        if not clean_path_contains_terms(clean_path, USER_CONTROLLED_TERMS):
            continue

        filtered.append(flow)
    return filtered


def normalize_source(src: str | None) -> str:
    if not src:
        return "internal"
    src_lower = src.lower()
    if src_lower in {"item", "iter", "params"}:
        return "user_input"
    if any(term in src_lower for term in REQUEST_TERMS):
        return "http_request_meta"
    return "internal"


def extract_normalized_sink(clean_path: Sequence[Any], sink: str | None) -> str:
    for node in reversed(clean_path):
        if not isinstance(node, str):
            continue
        node_lower = node.lower()
        for keyword in DANGEROUS_SINK_KEYWORDS:
            if keyword in node_lower:
                return keyword
    if sink_matches_dangerous(sink):
        return min(
            (kw for kw in DANGEROUS_SINK_KEYWORDS if kw in sink.lower()),
            default="unknown",
            key=len,
        )
    return "unknown"


def majority_severity(severities: Iterable[str]) -> str:
    counter = Counter(s.lower() for s in severities if s)
    if not counter:
        return "unknown"
    most_common = counter.most_common()
    top_count = most_common[0][1]
    candidates = [sev for sev, count in most_common if count == top_count]
    order = {"critical": 0, "high": 1, "medium": 2, "low": 3, "unknown": 4}
    candidates.sort(key=lambda sev: order.get(sev, 99))
    return candidates[0]


def shortest_fix_hint(hints: Iterable[str]) -> str:
    valid_hints = [hint.strip() for hint in hints if isinstance(hint, str) and hint.strip()]
    if not valid_hints:
        return ""
    return min(valid_hints, key=len)


def cluster_flows(flows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    clusters: Dict[tuple[str, str, str], Dict[str, Any]] = {}
    for flow in flows:
        analysis = flow.get("analysis") or {}
        vuln_type = analysis.get("vulnerabilityType") or "Unknown"
        normalized_source = normalize_source(flow.get("src"))
        clean_path = flow.get("cleanPath") or []
        if not isinstance(clean_path, list):
            clean_path = []
        normalized_sink = extract_normalized_sink(clean_path, flow.get("sink"))
        key = (vuln_type, normalized_source, normalized_sink)

        bucket = clusters.setdefault(
            key,
            {
                "flows": [],
                "severities": [],
                "fixHints": [],
            },
        )
        bucket["flows"].append(flow)
        severity = analysis.get("severity")
        if isinstance(severity, str):
            bucket["severities"].append(severity)
        fix_hint = analysis.get("fixHint")
        if isinstance(fix_hint, str):
            bucket["fixHints"].append(fix_hint)

    results: List[Dict[str, Any]] = []
    for (vuln_type, source_norm, sink_norm), bucket in clusters.items():
        flows_in_bucket = bucket["flows"]
        result = {
            "type": vuln_type,
            "source": source_norm,
            "sink": sink_norm,
            "count": len(flows_in_bucket),
            "samples": flows_in_bucket[:2],
            "severity": majority_severity(bucket["severities"]),
            "fixHint": shortest_fix_hint(bucket["fixHints"]),
        }
        results.append(result)

    results.sort(key=lambda item: item["count"], reverse=True)
    return results


def build_output_path(input_path: Path, output_dir: Path) -> Path:
    stem = input_path.stem
    if stem.endswith("_report"):
        stem = stem[: -len("_report")] + "_final"
    else:
        stem = f"{stem}_final"
    return output_dir / f"{stem}.json"


def process_file(input_path: Path, output_dir: Path) -> Path:
    flows = load_flows(input_path)
    filtered = filter_flows(flows)
    clustered = cluster_flows(filtered)

    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = build_output_path(input_path, output_dir)
    with output_path.open("w", encoding="utf-8") as handle:
        json.dump(clustered, handle, indent=2, ensure_ascii=False)
    return output_path


def main() -> None:
    args = parse_args()
    for input_path in args.inputs:
        output_path = process_file(input_path.expanduser().resolve(), args.output_dir)
        print(f"Wrote {output_path}")


if __name__ == "__main__":
    main()
