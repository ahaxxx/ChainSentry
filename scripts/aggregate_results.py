from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, List

SEVERITY_LEVELS: tuple[str, ...] = ("High", "Medium", "Low", "Critical")
SEVERITY_LOOKUP = {level.lower(): level for level in SEVERITY_LEVELS}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Aggregate flow-level analysis results into a project report."
    )
    parser.add_argument(
        "--input", required=True, type=Path, help="Path to the flow analysis JSON file"
    )
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="Path where the aggregated JSON report should be written",
    )
    return parser.parse_args()


def load_analysis_data(path: Path) -> List[Dict[str, Any]]:
    path = path.expanduser().resolve()
    if not path.is_file():
        raise FileNotFoundError(f"Input file not found: {path}")

    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)

    if not isinstance(data, list):
        raise ValueError("Input JSON must be a list of flow analysis entries")

    for idx, entry in enumerate(data):
        if not isinstance(entry, dict):
            raise ValueError(f"Entry at index {idx} is not an object")
        analysis = entry.get("analysis")
        if not isinstance(analysis, dict):
            raise ValueError(f"Entry at index {idx} is missing a valid 'analysis' object")
    return data


def normalize_severity(value: Any) -> str:
    if value is None:
        raise ValueError("Missing severity for a vulnerable flow")
    severity_key = str(value).strip().lower()
    if severity_key not in SEVERITY_LOOKUP:
        valid = ", ".join(SEVERITY_LEVELS)
        raise ValueError(f"Unsupported severity '{value}'. Expected one of: {valid}")
    return SEVERITY_LOOKUP[severity_key]


def empty_severity_counter() -> Dict[str, int]:
    return {level: 0 for level in SEVERITY_LEVELS}


def aggregate_vulnerabilities(flows: List[Dict[str, Any]]) -> Dict[str, Any]:
    total_flows = len(flows)
    vulnerable_flows: List[Dict[str, Any]] = []
    type_buckets: Dict[str, Dict[str, Any]] = {}
    global_severity = empty_severity_counter()

    for idx, flow in enumerate(flows):
        analysis = flow["analysis"]
        if analysis.get("hasVulnerability") is not True:
            continue

        severity = normalize_severity(analysis.get("severity"))
        vuln_type = analysis.get("vulnerabilityType") or "Unknown"

        bucket = type_buckets.setdefault(
            vuln_type,
            {
                "occurrences": 0,
                "severityDistribution": empty_severity_counter(),
                "rootCauses": set(),
                "fixHints": set(),
                "flows": [],
            },
        )

        bucket["occurrences"] += 1
        bucket["severityDistribution"][severity] += 1
        global_severity[severity] += 1
        bucket["flows"].append(flow)

        root_cause = analysis.get("rootCause")
        if isinstance(root_cause, str) and root_cause.strip():
            bucket["rootCauses"].add(root_cause.strip())

        fix_hint = analysis.get("fixHint")
        if isinstance(fix_hint, str) and fix_hint.strip():
            bucket["fixHints"].add(fix_hint.strip())

        vulnerable_flows.append(flow)

    vulnerabilities = []
    for vuln_type, bucket in type_buckets.items():
        vulnerabilities.append(
            {
                "type": vuln_type,
                "occurrences": bucket["occurrences"],
                "severityDistribution": bucket["severityDistribution"],
                "rootCauses": sorted(bucket["rootCauses"]),
                "fixHints": sorted(bucket["fixHints"]),
                "flows": bucket["flows"],
            }
        )

    stats = {
        "totalFlows": total_flows,
        "vulnerableFlows": len(vulnerable_flows),
        "uniqueVulnerabilityTypes": list(type_buckets.keys()),
        "severityDistribution": global_severity,
    }

    return {"stats": stats, "vulnerabilities": vulnerabilities}


def write_report(path: Path, report: Dict[str, Any]) -> None:
    path = path.expanduser().resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2, ensure_ascii=False)


def main() -> None:
    args = parse_args()
    flows = load_analysis_data(args.input)
    project_id = args.input.expanduser().resolve().stem
    aggregation = aggregate_vulnerabilities(flows)
    report = {
        "project": project_id,
        "stats": aggregation["stats"],
        "vulnerabilities": aggregation["vulnerabilities"],
    }
    write_report(args.output, report)


if __name__ == "__main__":
    main()
