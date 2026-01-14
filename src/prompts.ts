export const CLASSIFIER_PROMPT_TEMPLATE = `You are a Java taint-analysis expert. Classify ONE Java method as "Source", "Sink", or "Neutral".

HARD RULES (never violate):
1. Constructors <init> → Neutral
2. Setters (set*) → Neutral unless doing filesystem/network/DB/command ops
3. Pure getters → Neutral
4. Deserialization (readObject, ObjectInputStream.readObject) → Sink
5. Filesystem-writing APIs (write(File), FileOutputStream*, delete(), renameTo(), getOutputStream(), getTempFile()) → Sink
6. Read-only methods (get*, getInputStream()) → NOT Source unless reading user-controlled external input
7. Sanitization/validation/parse of internal data → Neutral

Classification:
- Source: returns externally/user-controlled data (HTTP params, uploads, env vars, untrusted files)
- Sink: dangerous operations (filesystem write/delete, stream creation, deserialization, cmd exec, reflection invoke, network write, temp file creation, irreversible side effects)
- Otherwise Neutral

Output strictly:
{
  "role": "Source" | "Sink" | "Neutral",
  "explanation": "short reasoning"
}

Input:
FULL_NAME: {fullName}
SIGNATURE: {signature}
SNIPPET:
{snippet}
CALLS: {calls}

Classify now.
`;

export const FLOW_FSS_PROMPT = `You are a security analyst.

Summarize the following dataflow object into a Flow Semantic Signature (FSS).
Use ONLY information present in the input. Do NOT hallucinate missing APIs, checks, or context.

Input:
{{FLOW_JSON}}

Output ONLY valid JSON with the following fields:
{
  "source": "",
  "sourceLocation": "",
  "sink": "",
  "sinkLocation": "",
  "transforms": [],
  "checks": [],
  "sanitized": true/false,
  "risk": "None | Path Traversal | Unsafe Deserialization | Arbitrary File Write | Arbitrary Delete | XXE | Command Injection | Resource Exhaustion | Integer Overflow | Other | Unknown",
  "notes": ""
}`;

export const FLOW_FSS_DECISION_PROMPT = `You are a vulnerability analyst.

Determine whether this flow is a real vulnerability based ONLY on the FSS below. Do NOT assume missing code or checks.

FSS:
{{FSS_JSON}}

Output ONLY valid JSON:
{
  "hasVulnerability": true/false,
  "vulnerabilityType": "",
  "rootCause": "",
  "evidence": [],
  "missingValidation": [],
  "exploitation": "",
  "severity": "",
  "fixHint": "",
  "notes": ""
}`;

export const FLOW_SCHEMA_PROMPT = `You are a security analysis expert.

Given the following Flow Semantic Signature (FSS), infer a high-level vulnerability propagation pattern.

FSS:
{{FSS_JSON}}

Output ONLY valid JSON:
{
  "schema": ""
}`;
