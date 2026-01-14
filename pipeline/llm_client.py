# pipeline/llm_client.py
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Dict, Optional, Tuple

try:
    from tqdm import tqdm  # type: ignore
except ImportError:  # pragma: no cover - optional dependency
    tqdm = None

from openai import OpenAI

from prompts import CLASSIFIER_PROMPT

PROJECT_ROOT = Path(__file__).resolve().parents[1]
ENV_FILE = PROJECT_ROOT / ".env"


def _load_env_file(path: Path) -> None:
    if not path.exists():
        return
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            os.environ.setdefault(key, value)


_load_env_file(ENV_FILE)


OPENROUTER_BASE_URL = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")
API_KEY = os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OPENAI_API_KEY")
DEFAULT_MODEL = os.environ.get("CLASSIFY_MODEL") or os.environ.get("OPENROUTER_MODEL") or "gpt-4o-mini"

if not API_KEY:
    raise RuntimeError(
        "未检测到 OPENROUTER_API_KEY / OPENAI_API_KEY，请先在环境变量中配置 OpenRouter 的 API Key。"
    )

client = OpenAI(api_key=API_KEY, base_url=OPENROUTER_BASE_URL)


def _strip_code_fence(text: str) -> str:
    text = text.strip()
    fence_match = re.match(r"^```[a-zA-Z0-9_-]*\s*", text)
    if fence_match:
        text = text[fence_match.end():]
        if "```" in text:
            text = text[: text.rfind("```")]
    return text.strip()


def _parse_model_output(content: str) -> Tuple[str, str]:
    raw = _strip_code_fence(content)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        raise ValueError(f"LLM 输出不是合法 JSON: {raw}")

    if not isinstance(data, dict):
        raise ValueError("LLM 输出 JSON 必须是对象")

    role = str(data.get("role", "Neutral")).strip()
    explanation = str(data.get("explanation", "")).strip()

    normalized = role.lower()
    if normalized not in {"source", "sink", "neutral"}:
        normalized = "neutral"

    role_final = normalized.capitalize()
    return role_final, explanation


def _classify_single(idx: int, method: Dict, model_name: str) -> Tuple[int, Dict]:
    prompt = CLASSIFIER_PROMPT.format(
        name=method.get("name", ""),
        fullName=method.get("fullName", method.get("name", "")),
        signature=method.get("signature", ""),
        snippet=method.get("snippet", ""),
        calls=", ".join(method.get("calls", []) or []),
    )
    resp = client.chat.completions.create(
        model=model_name,
        messages=[{"role": "user", "content": prompt}],
    )
    raw_content = resp.choices[0].message.content or ""

    try:
        role, explanation = _parse_model_output(raw_content)
    except ValueError as e:
        print(f"[classify][warn] fallback Neutral: {e}")
        role, explanation = "Neutral", f"fallback: {raw_content.strip()}"

    enriched = dict(method)
    enriched["role"] = role
    enriched["roleExplanation"] = explanation
    return idx, enriched


def classify_methods(
    input_file: str,
    output_file: str,
    model_override: Optional[str] = None,
    max_concurrency: int = 1,
) -> None:
    with open(input_file, "r", encoding="utf-8") as f:
        methods = json.load(f)

    if not isinstance(methods, list):
        raise ValueError("输入 JSON 需为方法对象数组")

    model_name = model_override or DEFAULT_MODEL
    print(f"[classify] using model: {model_name}")

    total_methods = len(methods)
    progress_iterable = methods
    progress = None
    if tqdm is not None:
        progress = tqdm(methods, desc="[classify]", unit="method", total=total_methods)
        progress_iterable = progress
    else:
        print(f"[classify] total methods: {total_methods}")

    if max_concurrency <= 1:
        result = []
        for idx, m in enumerate(progress_iterable, start=1):
            if not isinstance(m, dict):
                continue
            _, enriched = _classify_single(idx, m, model_name)
            result.append(enriched)

            if tqdm is None and idx % 50 == 0:
                print(f"[classify] processed {idx} methods ...")

        if progress is not None:
            progress.close()
    else:
        max_workers = max(1, max_concurrency)
        result = [None] * total_methods
        if progress is None and tqdm is not None:
            # tqdm was disabled because import failed; nothing to do.
            pass
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = {}
            for idx, m in enumerate(methods):
                if not isinstance(m, dict):
                    continue
                future = executor.submit(_classify_single, idx, m, model_name)
                futures[future] = idx

            completed = 0
            for future in as_completed(futures):
                method_idx, enriched = future.result()
                result[method_idx] = enriched
                completed += 1
                if progress is not None:
                    progress.update(1)
                elif completed % 50 == 0:
                    print(f"[classify] processed {completed} methods ...")

        if progress is not None:
            progress.close()
        # filter None placeholders (in case non-dict entries were skipped)
        result = [entry for entry in result if entry is not None]

    output_path = Path(output_file)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False)

    print("[classify] wrote:", output_file)
