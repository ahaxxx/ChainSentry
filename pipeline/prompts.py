# pipeline/prompts.py

CLASSIFIER_PROMPT = """
You are a Java taint-analysis expert. Classify ONE Java method as "Source", "Sink", or "Neutral".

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
"""
