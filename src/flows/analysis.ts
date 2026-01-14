import { createHash } from "crypto";
import * as path from "path";
import { promises as fs } from "fs";
import OpenAI from "openai";
import * as vscode from "vscode";
import {
  FLOW_FSS_DECISION_PROMPT,
  FLOW_FSS_PROMPT,
  FLOW_SCHEMA_PROMPT,
} from "../prompts";
import { extractMessageContent, stripCodeFence } from "../utils/openaiHelpers";
import { ensureOutputChannel } from "../utils/output";
import { localize, localizeWithParams } from "../i18n";
import {
  FlowAnalysisRecord,
  FlowAnalysisResult,
  FlowDecisionDetails,
  FlowDecisionSummary,
  FlowPromptPayload,
  FlowRecord,
  FlowSemanticSignature,
} from "./types";

const BRAND_NAME = "ChainSentry";
const LOG_PREFIX = `[${BRAND_NAME}]`;

const DEFAULT_FLOW_LLM_REQUEST_TIMEOUT_MS = 180_000;

const FLOW_DECISION_FALLBACK = {
  hasVulnerability: false,
  vulnerabilityType: "Unknown",
  rootCause: "Failed to parse decision JSON.",
  evidence: [] as string[],
  missingValidation: [] as string[],
  exploitation: "",
  severity: "Medium",
  fixHint: "",
  notes: "",
};

function summarizeFlowPath(cleanPath?: string[]): {
  length: number;
  head: string[];
  tail: string[];
} {
  if (!Array.isArray(cleanPath) || cleanPath.length === 0) {
    return { length: 0, head: [], tail: [] };
  }
  const head = cleanPath.slice(0, 5);
  const tail = cleanPath.slice(-5);
  return { length: cleanPath.length, head, tail };
}

function buildFlowPromptPayload(flow: FlowRecord): FlowPromptPayload {
  return {
    src: typeof flow.src === "string" ? flow.src : "",
    srcLoc: typeof flow.srcLoc === "string" ? flow.srcLoc : undefined,
    sink: typeof flow.sink === "string" ? flow.sink : "",
    sinkLoc: typeof flow.sinkLoc === "string" ? flow.sinkLoc : undefined,
    cleanPath: Array.isArray(flow.cleanPath)
      ? flow.cleanPath.map((token) => String(token ?? ""))
      : [],
    pathSummary: summarizeFlowPath(
      Array.isArray(flow.cleanPath)
        ? flow.cleanPath.map((token) => String(token ?? ""))
        : [],
    ),
    notes: typeof flow.notes === "string" ? flow.notes : undefined,
  };
}

function buildFlowFssPrompt(payload: FlowPromptPayload): string {
  return FLOW_FSS_PROMPT.replace(
    "{{FLOW_JSON}}",
    JSON.stringify(payload, null, 2),
  );
}

function buildFlowSchemaPrompt(fss: FlowSemanticSignature): string {
  return FLOW_SCHEMA_PROMPT.replace(
    "{{FSS_JSON}}",
    JSON.stringify(fss, null, 2),
  );
}

function buildFlowDecisionPrompt(fss: FlowSemanticSignature): string {
  return FLOW_FSS_DECISION_PROMPT.replace(
    "{{FSS_JSON}}",
    JSON.stringify(fss, null, 2),
  );
}

function parseJsonObject(content: string): Record<string, unknown> {
  const cleaned = stripCodeFence(content);
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("LLM 输出必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

function parseFlowSemanticSignature(raw: string): FlowSemanticSignature {
  const payload = parseJsonObject(raw);
  return {
    source: String(payload.source ?? ""),
    sourceLocation: String(payload.sourceLocation ?? ""),
    sink: String(payload.sink ?? ""),
    sinkLocation: String(payload.sinkLocation ?? ""),
    transforms: Array.isArray(payload.transforms)
      ? payload.transforms.map((item) => String(item ?? ""))
      : [],
    checks: Array.isArray(payload.checks)
      ? payload.checks.map((item) => String(item ?? ""))
      : [],
    sanitized:
      typeof payload.sanitized === "boolean"
        ? payload.sanitized
        : String(payload.sanitized ?? "").trim().toLowerCase() === "true",
    risk: String(payload.risk ?? "Unknown"),
    notes: String(payload.notes ?? ""),
  };
}

function parseFlowDecision(raw: string): FlowDecisionDetails {
  const payload = {
    ...FLOW_DECISION_FALLBACK,
    ...parseJsonObject(raw),
  };
  const boolValue = (value: unknown): boolean => {
    if (typeof value === "boolean") {
      return value;
    }
    if (typeof value === "string") {
      return value.trim().toLowerCase() === "true";
    }
    return Boolean(value);
  };

  const asStringArray = (value: unknown): string[] => {
    if (Array.isArray(value)) {
      return value.map((item) => String(item ?? "")).filter(Boolean);
    }
    if (typeof value === "string" && value.trim()) {
      return [value.trim()];
    }
    return [];
  };

  const severityLookup: Record<string, string> = {
    low: "Low",
    medium: "Medium",
    high: "High",
    critical: "Critical",
  };

  const severityRaw = String(payload.severity ?? "Medium").toLowerCase();
  const severity = severityLookup[severityRaw] ?? severityLookup.medium;

  return {
    hasVulnerability: boolValue(payload.hasVulnerability),
    vulnerabilityType: String(payload.vulnerabilityType ?? "Unknown"),
    rootCause: String(payload.rootCause ?? ""),
    evidence: asStringArray(payload.evidence),
    missingValidation: asStringArray(payload.missingValidation),
    exploitation: String(payload.exploitation ?? ""),
    severity,
    fixHint: String(payload.fixHint ?? ""),
    notes: String(payload.notes ?? ""),
  };
}

function summarizeFlowDecision(
  decision: FlowDecisionDetails,
): FlowDecisionSummary {
  return {
    isVulnerable: decision.hasVulnerability,
    type: decision.vulnerabilityType || "Unknown",
    explanation:
      decision.rootCause ||
      decision.notes ||
      (decision.hasVulnerability
        ? localize(
            "模型标记为漏洞，但未提供原因。",
            "Model flagged as vulnerable but provided no reason.",
          )
        : localize("模型标记为安全。", "Model marked as safe.")),
  };
}

async function callFlowLlm(args: {
  client: OpenAI;
  model: string;
  prompt: string;
  requestTimeoutMs: number;
}): Promise<string> {
  const controller = new AbortController();
  const timeoutMs = Math.max(5_000, Math.floor(args.requestTimeoutMs));
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await args.client.chat.completions.create(
      {
        model: args.model,
        messages: [{ role: "user", content: args.prompt }],
        temperature: 0,
      },
      { signal: controller.signal },
    );
    const content = extractMessageContent(response.choices?.[0]?.message?.content);
    if (!content) {
      throw new Error(
        localize("LLM 返回空响应", "LLM returned empty response"),
      );
    }
    return content;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      const seconds = Math.round(timeoutMs / 1000);
      throw new Error(
        localizeWithParams(
          "Flow LLM 请求超时（超过 {seconds} 秒）",
          "Flow LLM request timed out (>{seconds} seconds)",
          { seconds },
        ),
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function ensureFlowId(flow: FlowRecord, index: number): string {
  if (typeof flow.flowId === "string" && flow.flowId.trim()) {
    return flow.flowId.trim();
  }
  if (typeof flow.id === "string" && flow.id.trim()) {
    return flow.id.trim();
  }
  const source = JSON.stringify({
    src: flow.src,
    sink: flow.sink,
    cleanPath: flow.cleanPath,
  });
  const hash = createHash("sha1").update(source).digest("hex").slice(0, 8);
  return `flow_${index}_${hash}`;
}

async function analyzeSingleFlow(args: {
  flow: FlowRecord;
  index: number;
  client: OpenAI;
  model: string;
  requestTimeoutMs: number;
}): Promise<FlowAnalysisResult> {
  const flowId = ensureFlowId(args.flow, args.index);
  const promptPayload = buildFlowPromptPayload(args.flow);
  const fssPrompt = buildFlowFssPrompt(promptPayload);
  const rawFss = await callFlowLlm({
    client: args.client,
    model: args.model,
    prompt: fssPrompt,
    requestTimeoutMs: args.requestTimeoutMs,
  });
  const fss = parseFlowSemanticSignature(rawFss);

  const schemaPrompt = buildFlowSchemaPrompt(fss);
  const rawSchema = await callFlowLlm({
    client: args.client,
    model: args.model,
    prompt: schemaPrompt,
    requestTimeoutMs: args.requestTimeoutMs,
  });
  let schema = "Unknown";
  try {
    const parsedSchema = parseJsonObject(rawSchema);
    if (typeof parsedSchema.schema === "string" && parsedSchema.schema.trim()) {
      schema = parsedSchema.schema.trim();
    }
  } catch {
    schema = "Unknown";
  }

  const decisionPrompt = buildFlowDecisionPrompt(fss);
  const rawDecision = await callFlowLlm({
    client: args.client,
    model: args.model,
    prompt: decisionPrompt,
    requestTimeoutMs: args.requestTimeoutMs,
  });
  const decision = parseFlowDecision(rawDecision);
  const summary = summarizeFlowDecision(decision);

  return {
    flowId,
    fss,
    schema,
    decision,
    summary,
  };
}

export async function runFlowAnalysis(args: {
  inputPath: string;
  outputPath: string;
  model: string;
  client: OpenAI;
  maxConcurrency: number;
  maxRetries: number;
  requestTimeoutMs?: number;
}): Promise<void> {
  const channel = ensureOutputChannel();
  const fileContent = await fs.readFile(args.inputPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileContent);
  } catch (error) {
    throw new Error(
      localizeWithParams(
        "无法解析清洗后的 flow JSON：{message}",
        "Failed to parse cleaned flow JSON: {message}",
        { message: (error as Error).message },
      ),
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      localize("清洗后的 flow JSON 必须是数组。", "Cleaned flow JSON must be an array."),
    );
  }
  const flows: FlowRecord[] = parsed.map((entry) =>
    typeof entry === "object" && entry
      ? (entry as FlowRecord)
      : { src: "", sink: "", path: [] },
  );
  const total = flows.length;
  if (total === 0) {
    vscode.window.showWarningMessage(
      localize("没有可供分析的数据流，跳过。", "No flows to analyze, skipping."),
    );
    return;
  }

  const concurrency = Math.max(1, Math.floor(args.maxConcurrency));
  const maxRetries = Math.max(1, Math.floor(args.maxRetries));
  const requestTimeoutMs =
    Math.max(
      5_000,
      Math.floor(
        args.requestTimeoutMs ?? DEFAULT_FLOW_LLM_REQUEST_TIMEOUT_MS,
      ),
    );
  channel.appendLine(
    `${LOG_PREFIX} ${localizeWithParams(
      "Flow 分析：总计 {total}，并发={concurrency}，最大重试={maxRetries}",
      "Flow analysis: total {total}, concurrency={concurrency}, max retries={maxRetries}",
      { total, concurrency, maxRetries },
    )}`,
  );

  const results: FlowAnalysisRecord[] = new Array(total);
  const progress = vscode.window.withProgress<FlowAnalysisRecord[]>(
    {
      location: vscode.ProgressLocation.Notification,
      title: localize("ChainSentry：Flow LLM 分析", "ChainSentry: Flow LLM analysis"),
      cancellable: false,
    },
    async (progressReporter) => {
      progressReporter.report({ message: `0 / ${total}` });
      let completed = 0;
      let cursor = 0;
      const workers: Promise<void>[] = [];

      const worker = async () => {
        while (true) {
          const current = cursor++;
          if (current >= total) {
            break;
          }
          const flow = flows[current];
          let attempt = 0;
          while (attempt < maxRetries) {
            attempt += 1;
            try {
              const analysis = await analyzeSingleFlow({
                flow,
                index: current,
                client: args.client,
                model: args.model,
                requestTimeoutMs,
              });
              results[current] = {
                ...flow,
                flowId: analysis.flowId,
                analysis,
              };
              break;
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error);
              channel.appendLine(
                `${LOG_PREFIX}[warn] ${localizeWithParams(
                  "Flow #{index} 第 {attempt}/{max} 次分析失败：{message}",
                  "Flow #{index} analysis failed on attempt {attempt}/{max}: {message}",
                  {
                    index: current + 1,
                    attempt,
                    max: maxRetries,
                    message,
                  },
                )}`,
              );
              if (attempt >= maxRetries) {
                results[current] = {
                  ...flow,
                  analysisError: message,
                };
              } else {
                await new Promise((resolve) =>
                  setTimeout(resolve, Math.min(2000 * attempt, 8000)),
                );
              }
            }
          }
          completed += 1;
          if (completed % Math.max(1, Math.floor(total / 10)) === 0) {
            channel.appendLine(
              `${LOG_PREFIX} ${localizeWithParams(
                "Flow 分析进度：{completed} / {total}",
                "Flow analysis progress: {completed} / {total}",
                { completed, total },
              )}`,
            );
          }
          progressReporter.report({ message: `${completed} / ${total}` });
        }
      };

      for (let i = 0; i < Math.min(concurrency, total); i += 1) {
        workers.push(worker());
      }
      await Promise.all(workers);
      return results;
    },
  );

  const finalResults = await progress;
  await fs.mkdir(path.dirname(args.outputPath), { recursive: true });
  await fs.writeFile(
    args.outputPath,
    JSON.stringify(finalResults, null, 2),
    "utf-8",
  );
  channel.appendLine(
    `${LOG_PREFIX} ${localizeWithParams(
      "Flow 分析完成，写入 {path}（共 {count} 条）。",
      "Flow analysis finished, output written to {path} ({count} entries).",
      { path: args.outputPath, count: finalResults.length },
    )}`,
  );
  vscode.window.showInformationMessage(
    localizeWithParams(
      "Flow 分析完成：{file}",
      "Flow analysis complete: {file}",
      { file: path.basename(args.outputPath) },
    ),
  );
}
