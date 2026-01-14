import * as path from "path";
import { promises as fs } from "fs";
import * as vscode from "vscode";
import { ensureOutputChannel } from "../utils/output";
import { localize, localizeWithParams } from "../i18n";

const BRAND_NAME = "ChainSentry";
const LOG_PREFIX = `[${BRAND_NAME}]`;
import {
  CleanFlowResult,
  CleanedFlowRecord,
  FlowControlInfo,
  FlowPathEntry,
  FlowPathNode,
  FlowRecord,
} from "./types";

const FLOW_NOISY_PATTERNS = [
  /^this(?:\..*)?$/i,
  /^<operator>.*$/i,
  /^ret$/i,
  /^<init>$/i,
];

const FLOW_MEANINGFUL_KEYWORDS = [
  "request",
  "param",
  "header",
  "cookie",
  "stream",
  "filename",
  "boundary",
  "write",
  "open",
  "load",
  "execute",
  "delete",
  "rename",
  "deserialize",
  "trim",
  "substring",
  "replace",
  "decode",
  "parse",
  "input",
  "body",
  "query",
  "url",
];

const FLOW_LOW_INFO_PATTERN = /^(?:this\.)?(get|set)[A-Za-z0-9_]+/;
const FLOW_FIELD_ACCESS_PATTERN = /^[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/;

function normalizeFlowControlInfo(input: unknown): FlowControlInfo | undefined {
  if (!input || typeof input !== "object") {
    return undefined;
  }
  const record = input as Record<string, unknown>;
  const info: FlowControlInfo = {};
  if (typeof record.code === "string" && record.code.trim()) {
    info.code = record.code.trim();
  }
  if (typeof record.file === "string" && record.file.trim()) {
    info.file = record.file.trim();
  }
  if (typeof record.line === "number" && Number.isFinite(record.line)) {
    info.line = record.line;
  }
  if (typeof record.type === "string" && record.type.trim()) {
    info.type = record.type.trim();
  }
  if (
    info.code === undefined &&
    info.file === undefined &&
    info.line === undefined &&
    info.type === undefined
  ) {
    return undefined;
  }
  return info;
}

function normalizeFlowPathNode(input: unknown): FlowPathNode | undefined {
  if (!input || typeof input !== "object") {
    return undefined;
  }
  const record = input as Record<string, unknown>;
  const node: FlowPathNode = {};
  if (typeof record.id === "string" && record.id.trim()) {
    node.id = record.id.trim();
  } else if (typeof record.id === "number") {
    node.id = record.id.toString();
  }
  if (typeof record.code === "string" && record.code.trim()) {
    node.code = record.code;
  }
  if (typeof record.file === "string" && record.file.trim()) {
    node.file = record.file;
  }
  if (typeof record.line === "number" && Number.isFinite(record.line)) {
    node.line = record.line;
  }
  if (typeof record.type === "string" && record.type.trim()) {
    node.type = record.type;
  }
  if (typeof record.method === "string" && record.method.trim()) {
    node.method = record.method;
  }
  if (Array.isArray(record.controls)) {
    const controls = record.controls
      .map((entry) => normalizeFlowControlInfo(entry))
      .filter((entry): entry is FlowControlInfo => Boolean(entry));
    if (controls.length > 0) {
      node.controls = controls;
    }
  }
  if (
    node.id === undefined &&
    node.code === undefined &&
    node.file === undefined &&
    node.line === undefined &&
    node.type === undefined &&
    node.method === undefined &&
    node.controls === undefined
  ) {
    return undefined;
  }
  return node;
}

function buildFlowPathEntries(
  rawPath: unknown,
  rawNodes?: unknown,
): FlowPathEntry[] {
  const tokens: string[] = [];
  const nodes: (FlowPathNode | undefined)[] = [];
  if (Array.isArray(rawPath)) {
    for (const entry of rawPath) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const normalized = normalizeFlowPathNode(entry);
        const codeValue =
          typeof (entry as Record<string, unknown>).code === "string"
            ? String((entry as Record<string, unknown>).code)
            : JSON.stringify(entry);
        tokens.push(codeValue);
        nodes.push(normalized);
      } else {
        tokens.push(String(entry ?? ""));
        nodes.push(undefined);
      }
    }
  }
  const normalizedNodes =
    Array.isArray(rawNodes) && rawNodes.length > 0
      ? rawNodes.map((entry) => normalizeFlowPathNode(entry))
      : [];
  if (tokens.length === 0 && normalizedNodes.length > 0) {
    for (const normalized of normalizedNodes) {
      tokens.push(normalized?.code ?? "(unknown node)");
      nodes.push(normalized);
    }
  } else {
    for (let i = 0; i < normalizedNodes.length; i += 1) {
      const normalized = normalizedNodes[i];
      if (normalized) {
        nodes[i] = normalized;
      }
    }
    if (normalizedNodes.length > tokens.length) {
      for (let i = tokens.length; i < normalizedNodes.length; i += 1) {
        const normalized = normalizedNodes[i];
        tokens.push(normalized?.code ?? "(unknown node)");
        nodes.push(normalized);
      }
    }
  }
  return tokens.map((token, index) => ({
    token,
    node: nodes[index] ?? {},
  }));
}

function formatFlowNodeLocation(node?: FlowPathNode): string | undefined {
  if (!node || !node.file) {
    return undefined;
  }
  const fileName = path.basename(node.file);
  if (node.line !== undefined) {
    return `${fileName}:${node.line}`;
  }
  return fileName;
}

function formatFlowToken(entry: FlowPathEntry): string {
  const node = entry.node ?? {};
  const parts: string[] = [];
  const baseCode = (node.code ?? entry.token)?.trim();
  const baseLooksNoisy =
    typeof baseCode === "string" && baseCode.length > 0
      ? FLOW_NOISY_PATTERNS.some((pattern) => pattern.test(baseCode))
      : false;
  if (baseCode && !baseLooksNoisy) {
    parts.push(baseCode);
  }
  if (node.method) {
    parts.push(`@${node.method}`);
  }
  if (node.type) {
    parts.push(`<${node.type}>`);
  }
  const location = formatFlowNodeLocation(node);
  if (location) {
    parts.push(location);
  }
  if (parts.length === 0 && node.id) {
    parts.push(`#${node.id}`);
  }
  if (baseCode && baseLooksNoisy) {
    parts.push(baseCode);
  }
  return parts.join(" | ") || entry.token;
}

function removeFlowConsecutiveDuplicateEntries(
  entries: FlowPathEntry[],
): FlowPathEntry[] {
  const result: FlowPathEntry[] = [];
  for (const entry of entries) {
    const previous = result[result.length - 1];
    if (!previous || previous.token !== entry.token) {
      result.push(entry);
    }
  }
  return result;
}

function truncateFlowEntries(
  entries: FlowPathEntry[],
): { entries: FlowPathEntry[]; truncated: boolean } {
  if (entries.length <= 25) {
    return { entries, truncated: false };
  }
  const head = entries.slice(0, 10);
  const tail = entries.slice(-10);
  return {
    entries: [...head, { token: "...", node: {} }, ...tail],
    truncated: true,
  };
}

function isFlowTokenNoisy(token: string): boolean {
  const stripped = token.trim();
  if (!stripped) {
    return true;
  }
  return FLOW_NOISY_PATTERNS.some((pattern) => pattern.test(stripped));
}

function isFlowTokenMeaningful(token: string): boolean {
  const lower = token.toLowerCase();
  return FLOW_MEANINGFUL_KEYWORDS.some((keyword) => lower.includes(keyword));
}

function isFlowTokenLowInfo(token: string): boolean {
  if (isFlowTokenMeaningful(token)) {
    return false;
  }
  if (FLOW_LOW_INFO_PATTERN.test(token)) {
    return true;
  }
  if (
    FLOW_FIELD_ACCESS_PATTERN.test(token) &&
    !token.includes("(") &&
    !token.includes(")")
  ) {
    return true;
  }
  return false;
}

function removeFlowConsecutiveDuplicates(nodes: string[]): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    if (result[result.length - 1] !== node) {
      result.push(node);
    }
  }
  return result;
}

function truncateFlowPath(
  nodes: string[],
): {
  nodes: string[];
  truncated: boolean;
} {
  if (nodes.length <= 25) {
    return { nodes, truncated: false };
  }
  const head = nodes.slice(0, 10);
  const tail = nodes.slice(-10);
  return { nodes: [...head, "...", ...tail], truncated: true };
}

export function cleanFlowPath(
  rawPath: unknown,
  rawNodes?: unknown,
): CleanFlowResult | undefined {
  const entries = buildFlowPathEntries(rawPath, rawNodes).map((entry) => ({
    token: formatFlowToken(entry),
    node: entry.node,
  }));
  if (entries.length === 0) {
    return undefined;
  }

  const originalLen = entries.length;
  const filtered = entries.filter((entry) => {
    const token = entry.token;
    return !isFlowTokenNoisy(token) && !isFlowTokenLowInfo(token);
  });
  const deduped = removeFlowConsecutiveDuplicateEntries(filtered);
  const cleanedLen = deduped.length;
  const { entries: truncatedEntries, truncated } = truncateFlowEntries(deduped);

  const removed = originalLen - cleanedLen;
  const notesParts = [
    `original=${originalLen}`,
    `cleaned=${cleanedLen}`,
    `removed=${removed}`,
    "rules=noisy+lowinfo+dedup",
  ];
  if (truncated) {
    notesParts.push(`truncated_to=${truncatedEntries.length}`);
  }

  const cleanPath = truncatedEntries.map((entry) => entry.token);
  const cleanPathNodes = truncatedEntries.map((entry) => entry.node);
  if (cleanPath.length !== cleanPathNodes.length) {
    cleanPathNodes.length = cleanPath.length;
  }

  return {
    cleanPath,
    cleanPathNodes,
    notes: notesParts.join("; "),
  };
}

export async function runCleanFlows(args: {
  inputPath: string;
  outputPath: string;
}): Promise<void> {
  const channel = ensureOutputChannel();
  channel.appendLine(
    `${LOG_PREFIX} ${localizeWithParams(
      "数据流清洗：输入 {input} → 输出 {output}",
      "Flow cleaning: input {input} → output {output}",
      { input: args.inputPath, output: args.outputPath },
    )}`,
  );

  const rawContent = await fs.readFile(args.inputPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch (error) {
    throw new Error(
      localizeWithParams(
        "无法解析数据流 JSON：{message}",
        "Failed to parse flow JSON: {message}",
        { message: (error as Error).message },
      ),
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      localize("数据流 JSON 必须是数组", "Flow JSON must be an array"),
    );
  }

  const cleaned: CleanedFlowRecord[] = [];
  for (const entry of parsed as FlowRecord[]) {
    const result = cleanFlowPath(entry.path, entry.pathNodes);
    if (!result) {
      continue;
    }
    cleaned.push({
      src: typeof entry.src === "string" ? entry.src : "",
      srcLoc: typeof entry.srcLoc === "string" ? entry.srcLoc : undefined,
      sink: typeof entry.sink === "string" ? entry.sink : "",
      sinkLoc: typeof entry.sinkLoc === "string" ? entry.sinkLoc : undefined,
      cleanPath: result.cleanPath,
      cleanPathNodes: result.cleanPathNodes,
      notes: result.notes,
    });
  }

  await fs.mkdir(path.dirname(args.outputPath), { recursive: true });
  await fs.writeFile(args.outputPath, JSON.stringify(cleaned, null, 2), "utf-8");

  channel.appendLine(
    `${LOG_PREFIX} ${localizeWithParams(
      "数据流清洗完成：{path}（共 {count} 条）",
      "Flow cleaning finished: {path} (count={count})",
      { path: args.outputPath, count: cleaned.length },
    )}`,
  );
  vscode.window.showInformationMessage(
    localizeWithParams(
      "数据流清洗完成：{file}",
      "Flow cleaning complete: {file}",
      { file: path.basename(args.outputPath) },
    ),
  );
}
