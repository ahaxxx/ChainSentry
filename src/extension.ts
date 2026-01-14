import * as vscode from "vscode";
import { spawn } from "child_process";
import * as path from "path";
import { promises as fs } from "fs";
import { createHash, randomBytes } from "crypto";
import OpenAI from "openai";
import { fetch as undiciFetch, Headers, FormData, Request } from "undici";
import { DEFAULT_QUERY_TEMPLATE } from "./defaultQueryTemplate";
import { CLASSIFIER_PROMPT_TEMPLATE } from "./prompts";
import { getConfigPanelHtml } from "./webview/configPanel";
import { runCleanFlows } from "./flows/cleaner";
import { runFlowAnalysis } from "./flows/analysis";
import {
  runJoernParse,
  runExportApi,
  runCleanApi,
  runExtractFlows,
} from "./pipeline/executors";
import { FlowAnalysisRecord, FlowPathNode } from "./flows/types";
import {
  ensureFileExistsOrError,
  getProjectPaths,
  getStoredLabelConfig,
  getStoredReviewNotes,
  saveReviewNote,
  saveStoredLabelConfig,
  getWorkspaceContext,
  getWorkspaceFolder,
  ProjectPaths,
  WorkspaceContext,
  StoredLabelConfig,
  formatErrorMessage,
  initExtensionContext,
  getExtensionContext,
  pathExists,
} from "./context";
import { extractMessageContent, stripCodeFence } from "./utils/openaiHelpers";
import { ensureOutputChannel, getOutputChannel } from "./utils/output";
import { localize, localizeWithParams } from "./i18n";

const BRAND_NAME = "ChainSentry";
const LOG_PREFIX = `[${BRAND_NAME}]`;

const globalWithFetch = globalThis as typeof globalThis & {
  fetch?: typeof fetch;
  Headers?: typeof Headers;
  Request?: typeof Request;
  FormData?: typeof FormData;
};

if (typeof globalWithFetch.fetch !== "function") {
  globalWithFetch.fetch = undiciFetch as typeof fetch;
  globalWithFetch.Headers = Headers as typeof Headers;
  globalWithFetch.Request = Request as typeof Request;
  globalWithFetch.FormData = FormData as typeof FormData;
}

type FlowNoteCommandPayload = {
  flowId?: string;
  src?: string;
  sink?: string;
  note?: string;
  autoNote?: string;
};

type FlowWithNote = FlowAnalysisRecord & {
  note?: string;
  autoReviewNote?: string;
};

function summarizeText(value: string, maxLength = 80): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return "";
  }
  return singleLine.length > maxLength
    ? `${singleLine.slice(0, maxLength)}…`
    : singleLine;
}

class FlowNoteItem extends vscode.TreeItem {
  constructor(
    payload: FlowNoteCommandPayload,
    displayText?: string,
    isAuto = false,
  ) {
    const condensed = displayText ? summarizeText(displayText) : undefined;
    const manualLabel = localize("笔记", "Review Note");
    const autoLabel = localize("自动裁决", "Auto Decision");
    const prefix = payload.note ? manualLabel : isAuto ? autoLabel : manualLabel;
    const addPrompt = localize(
      "笔记：点击添加审查结果",
      "Review Note: Click to record decision",
    );
    super(
      condensed
        ? `${prefix}：${condensed}`
        : isAuto && payload.autoNote
          ? `${autoLabel}：${summarizeText(payload.autoNote)}`
          : addPrompt,
      vscode.TreeItemCollapsibleState.None,
    );
    this.iconPath = new vscode.ThemeIcon(isAuto ? "lightbulb" : "note");
    this.tooltip =
      displayText ??
      payload.autoNote ??
      localize(
        "记录裁决摘要、修复建议、后续行动等。",
        "Capture decision summary, fix hints, follow-up tasks.",
      );
    if (payload.flowId && !isAuto) {
      this.command = {
        command: "patchflow.editFlowNote",
        title: localize("编辑审查笔记", "Edit Review Note"),
        arguments: [payload],
      };
    } else {
      this.description = localize(
        "缺少 flowId，无法保存笔记",
        "Missing flowId, unable to save note",
      );
    }
  }
}

async function openFlowLocationCommand(
  node?: FlowPathNode,
  workspaceRoot?: string,
): Promise<void> {
  if (!node?.file) {
    vscode.window.showWarningMessage(
      localize(
        "该节点缺少文件信息，无法跳转。",
        "Cannot jump: node is missing file info.",
      ),
    );
    return;
  }
  const root =
    workspaceRoot ??
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
    undefined;
  const absolutePath = path.isAbsolute(node.file)
    ? node.file
    : root
      ? path.join(root, node.file)
      : undefined;
  if (!absolutePath) {
    vscode.window.showWarningMessage(
      localize("无法解析节点文件路径。", "Unable to resolve file path for node."),
    );
    return;
  }
  try {
    const document = await vscode.workspace.openTextDocument(absolutePath);
    const editor = await vscode.window.showTextDocument(document, {
      preview: true,
    });
    const line = Math.max(0, Math.floor((node.line ?? 1) - 1));
    const range = new vscode.Range(line, 0, line, 0);
    editor.selection = new vscode.Selection(range.start, range.end);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : localize("未知错误，查看输出面板了解详情。", "Unknown error, see output channel.");
    vscode.window.showErrorMessage(
      localize("无法打开文件：{msg}", "Failed to open file: {msg}").replace(
        "{msg}",
        message,
      ),
    );
  }
}

async function editFlowNoteCommand(
  payload?: FlowNoteCommandPayload,
): Promise<void> {
  const flowId = payload?.flowId;
  if (!flowId) {
    vscode.window.showWarningMessage(
      localize("无法保存笔记：缺少 flowId。", "Cannot save note: flowId missing."),
    );
    return;
  }
  const title =
    payload?.src && payload?.sink
      ? `${payload.src} → ${payload.sink}`
      : localize("Flow 审查笔记", "Flow Review Note");
  const input = await vscode.window.showInputBox({
    title: localizeWithParams(
      "编辑审查笔记 ({title})",
      "Edit review note ({title})",
      { title },
    ),
    prompt: localize(
      "记录裁决摘要、修复建议、后续行动等。",
      "Capture decision summary, fix hints, follow-up steps.",
    ),
    value: payload?.note ?? "",
    placeHolder:
      payload?.autoNote ??
      localize(
        "例如：缺失输入校验，应在 handler 中添加白名单检查。",
        "e.g. Missing input validation, add whitelist in handler.",
      ),
    ignoreFocusOut: true,
  });
  if (typeof input === "undefined") {
    return;
  }
  await saveReviewNote(flowId, input);
  riskTreeProviderInstance?.updateFlowNote(flowId, input);
  const savedMessage = input.trim().length > 0
    ? localize("审查笔记已保存", "Review note saved")
    : localize("审查笔记已清除", "Review note cleared");
  const contextLabel =
    payload?.src && payload?.sink
      ? `${payload.src} → ${payload.sink}`
      : undefined;
  vscode.window.showInformationMessage(
    contextLabel
      ? `${savedMessage}（${contextLabel}）`
      : savedMessage,
  );
  refreshRiskTreeView();
}

async function performGenerateCpg(ctx: WorkspaceContext): Promise<void> {
  await runJoernParse({
    workspaceFolder: ctx.workspaceFolder,
    caseId: ctx.paths.caseId,
  });
}

async function performExportApi(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  await fs.mkdir(paths.apiDir, { recursive: true });
  await ensureFileExistsOrError(
    paths.cpgPath,
    localizeWithParams(
      "未找到 CPG 文件：{path}。请先运行 “生成 CPG”。",
      'Missing CPG file: {path}. Run "Generate CPG" first.',
      { path: paths.cpgPath },
    ),
  );
  await runExportApi({
    projectPath: paths.projectPath,
    cpgPath: paths.cpgPath,
    outputPath: paths.apiPath,
  });
}

async function performCleanApi(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  await fs.mkdir(paths.apiDir, { recursive: true });
  await ensureFileExistsOrError(
    paths.apiPath,
    localizeWithParams(
      "未找到 API JSON：{path}。请先运行 “导出 API JSON”。",
      'Missing API JSON: {path}. Run "Export API JSON" first.',
      { path: paths.apiPath },
    ),
  );
  await runCleanApi({
    projectPath: paths.projectPath,
    apiDir: paths.apiDir,
  });
}

async function performLabelMethods(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  const config = vscode.workspace.getConfiguration("patchflow");
  const maxConcurrency = config.get<number>("labelMaxConcurrency", 30) ?? 30;
  const mockMode = config.get<boolean>("labelMockMode", false) ?? false;
  const stored = getStoredLabelConfig();
  if (!stored.apiBase || !stored.apiKey || !stored.model) {
    const action = localize("打开 LLM 配置面板", "Open LLM Config Panel");
    const picked = await vscode.window.showErrorMessage(
      localize(
        "请先在左侧「LLM 配置」面板中保存 API Base / Model / Key。",
        "Please save API Base / Model / Key in the “LLM Config” panel first.",
      ),
      action,
    );
    if (picked === action) {
      await vscode.commands.executeCommand("workbench.view.extension.patchflow");
      await vscode.commands.executeCommand("patchflowConfig.focus");
    }
    throw new Error(
      localize("缺少 LLM 配置", "LLM configuration is missing"),
    );
  }

  await ensureFileExistsOrError(
    paths.cleanApiPath,
    localizeWithParams(
      "未找到清洗后的 API JSON：{path}。请先运行 “清洗 API JSON”。",
      'Missing cleaned API JSON: {path}. Run "Clean API JSON" first.',
      { path: paths.cleanApiPath },
    ),
  );
  await fs.mkdir(paths.labelsDir, { recursive: true });
  await runLabelMethods({
    inputPath: paths.cleanApiPath,
    outputPath: paths.labelsPath,
    apiBase: stored.apiBase,
    apiKey: stored.apiKey,
    model: stored.model,
    maxConcurrency: Math.max(1, Math.floor(maxConcurrency)),
    mockMode,
  });
}

async function performGenerateQueries(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  const config = vscode.workspace.getConfiguration("patchflow");
  const templatePathSetting =
    config.get<string>("queryTemplatePath", "queries/TEMPLATE.sc") ??
    "queries/TEMPLATE.sc";
  const channel = ensureOutputChannel();

  const template = await loadQueryTemplate(templatePathSetting, paths.projectPath);
  await fs.mkdir(paths.queryDir, { recursive: true });
  await ensureFileExistsOrError(
    paths.labelsPath,
    `未找到标签文件：${paths.labelsPath}。请先运行 “方法打标”。`,
  );

  channel.appendLine(
    `${LOG_PREFIX} ${localize(
      "读取标签文件",
      "Reading label file",
    )}：${path.relative(paths.projectPath, paths.labelsPath)}`,
  );
  const records = await readLabelRecords(paths.labelsPath);
  const { sources, sinks } = collectRoleSets(records);

  channel.appendLine(`${LOG_PREFIX} sources: ${sources.size}, sinks: ${sinks.size}`);
  if (sources.size === 0) {
    channel.appendLine(
      `${LOG_PREFIX}[warn] ${localize(
        "没有 Source，生成的正则将匹配空集。",
        "No Source detected; generated regex will match nothing.",
      )}`,
    );
  }
  if (sinks.size === 0) {
    channel.appendLine(
      `${LOG_PREFIX}[warn] ${localize(
        "没有 Sink，生成的正则将匹配空集。",
        "No Sink detected; generated regex will match nothing.",
      )}`,
    );
  }

  const sourceRegex = buildRegex(sources);
  const sinkRegex = buildRegex(sinks);
  const filled = fillQueryTemplate(template, sourceRegex, sinkRegex);
  const annotated = annotateQueryHeader(filled, paths.caseId);
  await fs.writeFile(paths.queryPath, annotated, "utf-8");
  channel.appendLine(
    `${LOG_PREFIX} ${localize(
      "已生成查询",
      "Query generated",
    )}：${path.relative(paths.projectPath, paths.queryPath)}`,
  );

  vscode.window.showInformationMessage(
    `查询脚本生成完成：${path.basename(paths.queryPath)}`,
  );
}

async function performExtractFlows(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  await ensureFileExistsOrError(
    paths.cpgPath,
    `未找到 CPG 文件：${paths.cpgPath}。请先运行 “生成 CPG”。`,
  );
  await ensureFileExistsOrError(
    paths.queryPath,
    `未找到查询脚本：${paths.queryPath}。请先运行 “生成查询脚本”。`,
  );
  await fs.mkdir(paths.flowDir, { recursive: true });

  await runExtractFlows({
    projectPath: paths.projectPath,
    cpgPath: paths.cpgPath,
    queryPath: paths.queryPath,
    outputPath: paths.flowPath,
  });
}

async function performCleanFlows(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  await ensureFileExistsOrError(
    paths.flowPath,
    `未找到数据流文件：${paths.flowPath}。请先运行 “提取数据流”。`,
  );
  await runCleanFlows({
    inputPath: paths.flowPath,
    outputPath: paths.cleanFlowPath,
  });
}

async function performAnalyzeFlows(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  const config = vscode.workspace.getConfiguration("patchflow");
  const stored = getStoredLabelConfig();
  if (!stored.apiBase || !stored.apiKey || !stored.model) {
    const action = "打开 LLM 配置面板";
    const picked = await vscode.window.showErrorMessage(
      "请先在左侧「LLM 配置」面板中保存 API Base / Model / Key。",
      action,
    );
    if (picked === action) {
      await vscode.commands.executeCommand("workbench.view.extension.patchflow");
      await vscode.commands.executeCommand("patchflowConfig.focus");
    }
    throw new Error("缺少 LLM 配置");
  }
  const model = stored.model;
  const maxConcurrency =
    config.get<number>("flowAnalysisMaxConcurrency", 10) ?? 10;
  const maxRetries = config.get<number>("flowAnalysisMaxRetries", 3) ?? 3;

  await ensureFileExistsOrError(
    paths.cleanFlowPath,
    `未找到 clean flow 文件：${paths.cleanFlowPath}。请先运行 “清洗数据流”。`,
  );
  await fs.mkdir(paths.flowAnalysisDir, { recursive: true });

  const client = new OpenAI({
    apiKey: stored.apiKey,
    baseURL: stored.apiBase,
  });

  await runFlowAnalysis({
    inputPath: paths.cleanFlowPath,
    outputPath: paths.flowAnalysisPath,
    model,
    client,
    maxConcurrency,
    maxRetries,
  });
}
function createNonce(): string {
  return randomBytes(16).toString("base64").replace(/[^A-Za-z0-9]+/g, "");
}

type MethodRecord = {
  name?: string;
  fullName?: string;
  signature?: string;
  snippet?: string;
  calls?: string[];
  role?: string;
  roleExplanation?: string;
  [key: string]: unknown;
};

type RoleLabel = "Source" | "Sink" | "Neutral";

type LabeledMethod = MethodRecord & {
  role: RoleLabel;
  roleExplanation: string;
};

const ROLE_VALUES: RoleLabel[] = ["Source", "Sink", "Neutral"];

function formatClassifierPrompt(method: MethodRecord): string {
  const replacements: Record<string, string> = {
    fullName: String(method.fullName ?? method.name ?? "(unknown)"),
    signature: String(method.signature ?? "(unknown signature)"),
    snippet: String(method.snippet ?? "(no snippet provided)"),
    calls: Array.isArray(method.calls)
      ? method.calls.join(", ")
      : "(no call graph data)",
  };

  let prompt = CLASSIFIER_PROMPT_TEMPLATE;
  for (const [key, value] of Object.entries(replacements)) {
    prompt = prompt.replace(`{${key}}`, value);
  }
  return prompt;
}

function parseModelOutput(content: string): {
  role: RoleLabel;
  explanation: string;
} {
  const raw = stripCodeFence(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`LLM 输出不是合法 JSON：${raw}`);
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("LLM 输出 JSON 必须是对象");
  }

  const roleValue = (parsed as Record<string, unknown>).role;
  const explanationValue = (parsed as Record<string, unknown>).explanation;

  const normalizedRole =
    typeof roleValue === "string"
      ? ROLE_VALUES.find(
          (entry) => entry.toLowerCase() === roleValue.toLowerCase(),
        )
      : undefined;

  const role: RoleLabel = normalizedRole ?? "Neutral";
  const explanation =
    typeof explanationValue === "string" && explanationValue.trim().length > 0
      ? explanationValue.trim()
      : "模型未提供解释";

  return { role, explanation };
}

function createMockLabel(method: MethodRecord, index: number): LabeledMethod {
  const seed = `${method.fullName ?? method.name ?? "method"}#${index}`;
  const digest = createHash("sha256").update(seed).digest("hex");
  const choice =
    ROLE_VALUES[parseInt(digest.slice(0, 2), 16) % ROLE_VALUES.length];
  return {
    ...method,
    role: choice,
    roleExplanation: `[mock] deterministic output for ${seed}`,
  };
}

async function classifyWithClient(args: {
  client: OpenAI;
  model: string;
  method: MethodRecord;
}): Promise<LabeledMethod> {
  const prompt = formatClassifierPrompt(args.method);
  const response = await args.client.chat.completions.create({
    model: args.model,
    messages: [{ role: "user", content: prompt }],
    temperature: 0,
  });
  const rawContent = extractMessageContent(
    response.choices?.[0]?.message?.content,
  );
  const { role, explanation } = parseModelOutput(rawContent);
  return {
    ...args.method,
    role,
    roleExplanation: explanation,
  };
}

function collectRoleSets(records: MethodRecord[]): {
  sources: Set<string>;
  sinks: Set<string>;
} {
  const sources = new Set<string>();
  const sinks = new Set<string>();
  for (const record of records) {
    if (!record || typeof record !== "object") {
      continue;
    }
    const name =
      typeof record.name === "string" && record.name.trim().length > 0
        ? record.name.trim()
        : undefined;
    const role =
      typeof record.role === "string" && record.role.trim().length > 0
        ? record.role.trim()
        : undefined;
    if (!name || !role) {
      continue;
    }
    if (role === "Source") {
      sources.add(name);
    } else if (role === "Sink") {
      sinks.add(name);
    }
  }
  return { sources, sinks };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildRegex(names: Set<string>): string {
  if (names.size === 0) {
    return "(?!.)";
  }
  return Array.from(names)
    .sort()
    .map((name) => escapeRegex(name))
    .join("|");
}

function replaceTemplateSection(
  content: string,
  placeholder: string,
  replacement: string,
  pattern: RegExp,
): string {
  if (content.includes(placeholder)) {
    return content.replace(placeholder, replacement);
  }
  const globalFlags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  const globalPattern = new RegExp(pattern.source, globalFlags);
  const matches = [...content.matchAll(globalPattern)];
  if (matches.length > 0) {
    let result = content;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const match = matches[i];
      if (match.index === undefined) {
        continue;
      }
      const start = match.index;
      const end = start + match[0].length;
      if (i === 0) {
        result = `${result.slice(0, start)}${replacement}${result.slice(end)}`;
      } else {
        result = `${result.slice(0, start)}${result.slice(end)}`;
      }
    }
    return result;
  }
  return `${content.trimEnd()}\n${replacement}\n`;
}

function fillQueryTemplate(
  templateText: string,
  sourceRegex: string,
  sinkRegex: string,
): string {
  let content = templateText;
  const sourceBlock = [
    `val sourceRegex = "${sourceRegex}"`,
    `def source = cpg.call.name(sourceRegex).argument`,
  ].join("\n");
  content = replaceTemplateSection(
    content,
    "// {{SOURCE}}",
    sourceBlock,
    /^val\s+sourceRegex[^\n]*\ndef\s+source[^\n]*/m,
  );
  const sinkBlock = [
    `val sinkRegex   = "${sinkRegex}"`,
    `def sink   = cpg.call.name(sinkRegex).argument`,
  ].join("\n");
  content = replaceTemplateSection(
    content,
    "// {{SINK}}",
    sinkBlock,
    /^val\s+sinkRegex[^\n]*\ndef\s+sink[^\n]*/m,
  );
  content = replaceTemplateSection(
    content,
    "// {{SANITIZER}}",
    "def isSanitizedPath(path: Path) = false",
    /^def\s+isSanitizedPath[^\n]*/m,
  );
  return content;
}

function annotateQueryHeader(content: string, caseId: string): string {
  const marker = "// queries/TEMPLATE.sc";
  const replacement = `// queries/${caseId}.sc`;
  if (content.includes(marker)) {
    return content.replace(marker, replacement);
  }
  return content;
}

async function readLabelRecords(filePath: string): Promise<MethodRecord[]> {
  const raw = await fs.readFile(filePath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`无法解析标签文件 ${filePath}：${(error as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`标签文件内容必须是数组：${filePath}`);
  }
  return parsed as MethodRecord[];
}

async function loadQueryTemplate(
  configuredPath: string,
  projectPath: string,
): Promise<string> {
  const candidates: string[] = [];
  const extContext = getExtensionContext();
  if (configuredPath) {
    if (path.isAbsolute(configuredPath)) {
      candidates.push(configuredPath);
    } else {
      candidates.push(path.join(projectPath, configuredPath));
      if (extContext) {
        candidates.push(extContext.asAbsolutePath(configuredPath));
      }
    }
  }
  if (extContext) {
    const bundled = extContext.asAbsolutePath("queries/TEMPLATE.sc");
    if (!candidates.includes(bundled)) {
      candidates.push(bundled);
    }
  }

  for (const candidate of candidates) {
    if (await pathExists(candidate)) {
      return fs.readFile(candidate, "utf-8");
    }
  }
  return DEFAULT_QUERY_TEMPLATE;
}

class PatchflowConfigProvider implements vscode.WebviewViewProvider {
  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void | Thenable<void> {
    webviewView.webview.options = {
      enableScripts: true,
    };
    webviewView.webview.html = this.getHtml(webviewView.webview);

    const postInit = () => {
      const config = vscode.workspace.getConfiguration("patchflow");
      const labelConcurrency =
        config.get<number>("labelMaxConcurrency", 30) ?? 30;
      const flowConcurrency =
        config.get<number>("flowAnalysisMaxConcurrency", 10) ?? 10;
      const stored = getStoredLabelConfig();
      webviewView.webview.postMessage({
        type: "init",
        payload: { ...stored, labelConcurrency, flowConcurrency },
      });
    };

    postInit();
    const disposable = vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("patchflow.labelMaxConcurrency") ||
        event.affectsConfiguration("patchflow.flowAnalysisMaxConcurrency")
      ) {
        postInit();
      }
    });
    webviewView.onDidDispose(() => {
      disposable.dispose();
    });

    webviewView.webview.onDidReceiveMessage(async (message) => {
      if (message?.type !== "save") {
        return;
      }
      const payload = message.payload ?? {};
      const apiBase: string | undefined =
        typeof payload.apiBase === "string" && payload.apiBase.trim()
          ? payload.apiBase.trim()
          : undefined;
      const apiKey: string | undefined =
        typeof payload.apiKey === "string" && payload.apiKey.trim()
          ? payload.apiKey.trim()
          : undefined;
      const model: string | undefined =
        typeof payload.model === "string" && payload.model.trim()
          ? payload.model.trim()
          : undefined;
      const labelConcurrency = Number(payload.labelConcurrency);
      const flowConcurrency = Number(payload.flowConcurrency);
      const channel = ensureOutputChannel();
      if (
        !apiBase ||
        !apiKey ||
        !model ||
        !Number.isFinite(labelConcurrency) ||
        !Number.isFinite(flowConcurrency)
      ) {
        channel.appendLine("[Patchflow][error] 配置参数不完整，无法保存。");
        webviewView.webview.postMessage({
          type: "status",
          payload: {
            kind: "error",
            text: "配置参数不完整，请检查后重试。",
          },
        });
        return;
      }
      await saveStoredLabelConfig({
        apiBase,
        apiKey,
        model,
      });
      const config = vscode.workspace.getConfiguration("patchflow");
      await Promise.all([
        config.update(
          "labelMaxConcurrency",
          Math.max(1, Math.min(200, Math.floor(labelConcurrency))),
          vscode.ConfigurationTarget.Global,
        ),
        config.update(
          "flowAnalysisMaxConcurrency",
          Math.max(1, Math.min(200, Math.floor(flowConcurrency))),
          vscode.ConfigurationTarget.Global,
        ),
      ]);
      channel.appendLine("[Patchflow] 已保存 LLM 配置。");
      webviewView.webview.postMessage({
        type: "status",
        payload: {
          kind: "success",
          text: "配置已保存。",
        },
      });
    });
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = createNonce();
    const styles = webview.cspSource;
    return getConfigPanelHtml(nonce, styles);
  }
}

class FlowTreeItem extends vscode.TreeItem {
  constructor(
    public readonly flow: FlowWithNote,
    severityLabel: string,
  ) {
    super(
      `${severityLabel} · ${flow.src ?? "(unknown)"} → ${flow.sink ?? "(unknown)"}`,
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    this.description =
      flow.analysis?.decision?.vulnerabilityType ?? flow.analysis?.summary?.type ?? "";
    const iconName = flow.analysis?.summary?.isVulnerable ? "warning" : "pass";
    this.iconPath = new vscode.ThemeIcon(iconName);
    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(
      `**${flow.src ?? "(unknown)"} → ${flow.sink ?? "(unknown)"}**  \n`,
    );
    tooltip.appendMarkdown(
      `${localize("风险", "Risk")}：${
        flow.analysis?.decision?.vulnerabilityType ?? "Unknown"
      } / ${severityLabel}\n\n`,
    );
    tooltip.appendMarkdown(
      flow.analysis?.summary?.explanation ??
        flow.analysis?.decision?.rootCause ??
        flow.analysis?.decision?.notes ??
        localize("无模型解释。", "No model explanation."),
    );
    if (flow.note) {
      tooltip.appendMarkdown(
        `\n\n**${localize("审查笔记", "Review Note")}**\n${flow.note}`,
      );
    }
    tooltip.isTrusted = true;
    this.tooltip = tooltip;
  }
}

class FlowDetailGroupItem extends vscode.TreeItem {
  constructor(label: string, public readonly items: vscode.TreeItem[]) {
    super(
      label,
      items.length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    if (items.length === 0) {
      this.description = localize("无数据", "No data");
    }
    this.iconPath = new vscode.ThemeIcon("symbol-field");
  }
}

class WorkflowSectionItem extends vscode.TreeItem {
  constructor(
    label: string,
    public readonly items: vscode.TreeItem[],
    iconId = "list-selection",
    description?: string,
  ) {
    super(
      label,
      items.length > 0
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None,
    );
    this.iconPath = new vscode.ThemeIcon(iconId);
    if (description) {
      this.description = description;
      const tooltip = new vscode.MarkdownString();
      tooltip.appendMarkdown(`**${label}**\n\n${description}`);
      this.tooltip = tooltip;
    }
  }
}

class FlowPathNodeItem extends vscode.TreeItem {
  constructor(
    label: string,
    public readonly node: FlowPathNode,
    workspaceRoot?: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    if (node.file) {
      this.command = {
        command: "patchflow.openFlowLocation",
        title: "打开代码",
        arguments: [node, workspaceRoot],
      };
    }
    this.iconPath = new vscode.ThemeIcon("location");
  }
}

class FlowReviewTreeProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private cachedFlows: FlowWithNote[] = [];

  private workspaceRoot: string | undefined;

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  updateFlowNote(flowId: string, note: string | undefined): void {
    const target = this.cachedFlows.find((flow) => flow.flowId === flowId);
    if (!target) {
      return;
    }
    if (note && note.trim()) {
      target.note = note.trim();
    } else {
      delete target.note;
    }
  }

  async getChildren(
    element?: vscode.TreeItem,
  ): Promise<vscode.TreeItem[]> {
    if (element instanceof FlowTreeItem) {
      return this.buildFlowChildren(element.flow);
    }
    if (element instanceof FlowDetailGroupItem) {
      return element.items;
    }
    return this.loadFlowItems();
  }

  private async loadFlowItems(): Promise<vscode.TreeItem[]> {
    const folder = this.getDefaultWorkspaceFolder();
    if (!folder) {
      return [this.createInfoItem("未检测到工作区", "请先在 VS Code 中打开项目。")];
    }
    this.workspaceRoot = folder.uri.fsPath;
    const paths = getProjectPaths(folder);
    let parsed: unknown;
    try {
      const raw = await fs.readFile(paths.flowAnalysisPath, "utf-8");
      parsed = JSON.parse(raw);
    } catch {
      return [
        this.createInfoItem(
          "未找到 Flow 分析结果",
          "请先运行 “Flow LLM 分析”。",
        ),
      ];
    }
    if (!Array.isArray(parsed)) {
      return [this.createInfoItem("Flow 分析文件格式不正确。")];
    }
    const storedNotes = getStoredReviewNotes();
    const flows = (parsed as FlowAnalysisRecord[]).filter(
      (flow) =>
        flow.analysis?.summary?.isVulnerable ||
        flow.analysis?.decision?.hasVulnerability,
    );
    if (flows.length === 0) {
      return [this.createInfoItem("暂无模型判定的高风险 flow。")];
    }
    const flowsWithNotes = flows.map<FlowWithNote>((flow) => {
      const note = flow.flowId ? storedNotes[flow.flowId] : undefined;
      const autoReviewNote = this.buildAutoReviewNote(flow);
      return {
        ...flow,
        note,
        autoReviewNote: autoReviewNote || undefined,
      };
    });
    this.cachedFlows = flowsWithNotes;
    flowsWithNotes.sort((a, b) => this.sortBySeverity(a, b));
    return flowsWithNotes.map(
      (flow) =>
        new FlowTreeItem(flow, this.getSeverityLabel(flow) ?? "Unknown"),
    );
  }

  private getDefaultWorkspaceFolder():
    | vscode.WorkspaceFolder
    | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return undefined;
    }
    return folders[0];
  }

  private createInfoItem(label: string, description?: string): vscode.TreeItem {
    const item = new vscode.TreeItem(
      label,
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = description;
    item.iconPath = new vscode.ThemeIcon("info");
    return item;
  }

  private createFullPipelineItem(projectPath: string): vscode.TreeItem {
    const item = new vscode.TreeItem(
      "🚀 全流程分析",
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = "一键运行完整 Patchflow 流程";
    item.command = {
      command: "patchflow.runFullPipeline",
      title: "运行全流程",
    };
    item.tooltip = new vscode.MarkdownString(
      "**全流程分析**\n\n顺序执行 CPG → API → 标签 → Query → Flow → 分析。",
    );
    item.iconPath = new vscode.ThemeIcon("rocket");
    item.contextValue = "patchflow.fullPipeline";
    return item;
  }

  private buildWorkflowGroups(): WorkflowGroup[] {
    return [
      {
        id: "cpg",
        label: "CPG 预处理",
        iconId: "database",
        description: "CPG 构建 + API 预处理",
        stepIds: ["generateCpg", "exportApi", "cleanApi"],
      },
      {
        id: "labeling",
        label: "语义打标",
        iconId: "edit",
        description: "LLM 打标 + 查询生成",
        stepIds: ["labelMethods", "generateQueries"],
      },
      {
        id: "flows",
        label: "数据流分析",
        iconId: "git-merge",
        description: "Flow 提取与清洗",
        stepIds: ["extractFlows", "cleanFlows"],
      },
      {
        id: "analysis",
        label: "多 Agent 审查",
        iconId: "lightbulb",
        description: "LLM 多 Agent 流程与审阅",
        stepIds: ["analyzeFlows"],
      },
    ];
  }

  private sortBySeverity(a: FlowAnalysisRecord, b: FlowAnalysisRecord): number {
    const order: Record<string, number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
    };
    const sa =
      order[
        (this.getSeverityLabel(a) ?? "medium").toLowerCase() as keyof typeof order
      ] ?? 4;
    const sb =
      order[
        (this.getSeverityLabel(b) ?? "medium").toLowerCase() as keyof typeof order
      ] ?? 4;
    if (sa !== sb) {
      return sa - sb;
    }
    return (b.analysis?.decision?.evidence?.length ?? 0) -
      (a.analysis?.decision?.evidence?.length ?? 0);
  }

  private getSeverityLabel(flow: FlowAnalysisRecord): string | undefined {
    return flow.analysis?.decision?.severity ?? flow.analysis?.summary?.type;
  }

  private buildFlowChildren(flow: FlowWithNote): vscode.TreeItem[] {
    const items: vscode.TreeItem[] = [];
    const summaryItems: vscode.TreeItem[] = [];

    if (flow.analysis?.summary?.explanation) {
      summaryItems.push(
        this.createLeafItem(
          localize("模型解释", "Model Explanation"),
          flow.analysis.summary.explanation,
        ),
      );
    }
    if (flow.analysis?.decision?.rootCause) {
      summaryItems.push(
        this.createLeafItem(
          localize("根因", "Root Cause"),
          flow.analysis.decision.rootCause,
        ),
      );
    }
    if (flow.analysis?.schema) {
      summaryItems.push(
        this.createLeafItem("Schema", flow.analysis.schema),
      );
    }
    items.push(
      new FlowDetailGroupItem(
        localize("关键信息", "Key Details"),
        summaryItems,
      ),
    );

    const evidenceItems =
      (flow.analysis?.decision?.evidence ?? []).map((text, index) =>
        this.createLeafItem(
          localizeWithParams(
            "证据 #{index}",
            "Evidence #{index}",
            { index: index + 1 },
          ),
          text,
          "debug-breakpoint",
        ),
      );
    items.push(
      new FlowDetailGroupItem(
        localizeWithParams(
          "证据线索 ({count})",
          "Evidence Cues ({count})",
          { count: evidenceItems.length },
        ),
        evidenceItems,
      ),
    );

    const missingValidations =
      flow.analysis?.decision?.missingValidation?.map((text, index) =>
        this.createLeafItem(
          localizeWithParams(
            "缺失校验 #{index}",
            "Missing validation #{index}",
            { index: index + 1 },
          ),
          text,
          "question",
        ),
      ) ?? [];
    if (missingValidations.length > 0) {
      items.push(
        new FlowDetailGroupItem(
          localizeWithParams(
            "缺失校验 ({count})",
            "Missing Validation ({count})",
            { count: missingValidations.length },
          ),
          missingValidations,
        ),
      );
    }

    const unknownCodeLabel = localize("(unknown)", "(unknown)");
    const pathNodes = (flow.cleanPathNodes ?? []).map(
      (node, index) =>
        new FlowPathNodeItem(
          `${index + 1}. ${node.code ?? unknownCodeLabel} (${this.formatLocation(node)})`,
          node,
          this.workspaceRoot,
        ),
    );
    items.push(
      new FlowDetailGroupItem(
        localizeWithParams(
          "路径节点 ({count})",
          "Path Nodes ({count})",
          { count: pathNodes.length },
        ),
        pathNodes,
      ),
    );

    const noteItems: vscode.TreeItem[] = [];
    noteItems.push(
      new FlowNoteItem(
        {
          flowId: flow.flowId,
          src: flow.src,
          sink: flow.sink,
          note: flow.note,
          autoNote: flow.autoReviewNote,
        },
        flow.note,
        false,
      ),
    );
    if (flow.autoReviewNote) {
      noteItems.push(
        new FlowNoteItem(
          {
            flowId: flow.flowId,
            autoNote: flow.autoReviewNote,
          },
          flow.autoReviewNote,
          true,
        ),
      );
    }
    items.push(
      new FlowDetailGroupItem(
        localizeWithParams(
          "审查笔记 ({count})",
          "Review Notes ({count})",
          { count: noteItems.length },
        ),
        noteItems,
      ),
    );

    return items;
  }

  private buildAutoReviewNote(flow: FlowAnalysisRecord): string {
    const decision = flow.analysis?.decision;
    const summary = flow.analysis?.summary;
    const parts: string[] = [];
    const append = (label: string, value?: string | string[]) => {
      if (!value || (Array.isArray(value) && value.length === 0)) {
        return;
      }
      const text = Array.isArray(value) ? value.join(", ") : value;
      parts.push(
        localizeWithParams("{label}：{value}", "{label}: {value}", {
          label,
          value: text,
        }),
      );
    };
    if (decision?.vulnerabilityType) {
      append(localize("类型", "Type"), decision.vulnerabilityType);
    }
    if (decision?.severity) {
      append(localize("严重度", "Severity"), decision.severity);
    }
    if (decision?.rootCause) {
      append(localize("根因", "Root Cause"), decision.rootCause);
    }
    append(
      localize("缺失校验", "Missing Validation"),
      decision?.missingValidation,
    );
    if (decision?.fixHint) {
      append(localize("修复建议", "Fix Hint"), decision.fixHint);
    }
    if (decision?.notes) {
      parts.push(decision.notes);
    }
    if (summary?.explanation) {
      append(localize("说明", "Explanation"), summary.explanation);
    }
    return parts.join(" | ");
  }

  private createLeafItem(
    label: string,
    value: string,
    iconId = "comment",
  ): vscode.TreeItem {
    const fullLabel = value
      ? localizeWithParams("{label}：{value}", "{label}: {value}", {
          label,
          value,
        })
      : label;
    const item = new vscode.TreeItem(
      fullLabel,
      vscode.TreeItemCollapsibleState.None,
    );
    item.tooltip = value;
    item.iconPath = new vscode.ThemeIcon(iconId);
    return item;
  }

  private formatLocation(node: FlowPathNode): string {
    if (!node.file) {
      return localize("未知位置", "unknown location");
    }
    const fileName = path.basename(node.file);
    return node.line ? `${fileName}:${node.line}` : fileName;
  }
}

let treeProviderInstance: PatchflowTreeProvider | undefined;
let riskTreeProviderInstance: FlowReviewTreeProvider | undefined;
let treeProviderContext: vscode.ExtensionContext | undefined;

class PatchflowTreeProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();

  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(
    element?: vscode.TreeItem,
  ): Promise<vscode.TreeItem[]> {
    if (element instanceof WorkflowSectionItem) {
      return element.items;
    }
    if (element) {
      return [];
    }
    const folder = this.getDefaultWorkspaceFolder();
    if (!folder) {
      return [
        this.createInfoItem(
          localize("未检测到工作区", "No workspace detected"),
          localize(
            "请先在 VS Code 中打开一个工作区，然后重试。",
            "Open a workspace in VS Code and try again.",
          ),
        ),
      ];
    }

    const paths = getProjectPaths(folder);
    const statuses = await this.computeStepStatuses(paths);

    const items: vscode.TreeItem[] = [];
    items.push(this.createFullPipelineItem());

    const groups = this.buildWorkflowGroups();
    for (const group of groups) {
      const children = group.stepIds.map((id) => {
        const step = WORKFLOW_STEPS.find((entry) => entry.id === id);
        if (!step) {
          return undefined;
        }
        const status = statuses[step.id] ?? {
          completed: false,
          outputs: [],
        };
        return this.createStepItem(step, status, paths);
      });
      const filtered = children.filter(
        (child): child is vscode.TreeItem => Boolean(child),
      );
      items.push(
        new WorkflowSectionItem(group.label, filtered, group.iconId, group.description),
      );
    }

    items.push(
      new WorkflowSectionItem(
        localize("工具与输出", "Tools & Output"),
        UTILITY_COMMANDS.map((command) => this.createUtilityItem(command)),
        "tools",
        localize("辅助命令与日志出口", "Utility commands & log access"),
      ),
    );
    return items;
  }

  private getDefaultWorkspaceFolder(): vscode.WorkspaceFolder | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return undefined;
    }
    return folders[0];
  }

  private async computeStepStatuses(paths: ProjectPaths): Promise<
    Record<
      string,
      {
        completed: boolean;
        outputs: string[];
      }
    >
  > {
    const statuses: Record<
      string,
      {
        completed: boolean;
        outputs: string[];
      }
    > = {};

    for (const step of WORKFLOW_STEPS) {
      const raw = step.output(paths);
      const outputs = (Array.isArray(raw) ? raw : [raw]).filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      );
      const existence = await Promise.all(outputs.map((target) => pathExists(target)));
      statuses[step.id] = {
        completed: outputs.length > 0 && existence.every(Boolean),
        outputs,
      };
    }

    return statuses;
  }

  private createStepItem(
    step: WorkflowStep,
    status: StepStatus,
    paths: ProjectPaths,
  ): vscode.TreeItem {
    const item = new vscode.TreeItem(step.title, vscode.TreeItemCollapsibleState.None);
    const relativeOutputs = status.outputs
      .map((output) => path.relative(paths.projectPath, output))
      .filter(Boolean);
    const statusLabel = status.completed
      ? localize("完成", "Done")
      : localize("待处理", "Pending");
    const pathHint =
      relativeOutputs.length > 0
        ? relativeOutputs[0]
        : localize("尚未生成目标文件", "No output yet");
    item.description = `${statusLabel} · ${pathHint}`;
    const payload: WorkflowStepCommandPayload = {
      stepId: step.id,
      title: step.title,
      commandId: step.command,
      status,
      projectPath: paths.projectPath,
    };
    item.command = {
      command: "patchflow.executeWorkflowStep",
      title: step.title,
      arguments: [payload],
    };
    item.contextValue = status.completed
      ? "patchflow.step.completed"
      : "patchflow.step.pending";
    item.iconPath = new vscode.ThemeIcon(
      status.completed ? "check" : "circle-large-outline",
      status.completed
        ? new vscode.ThemeColor("testing.iconPassed")
        : new vscode.ThemeColor("disabledForeground"),
    );
    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**${step.title}**\n\n`);
    tooltip.appendMarkdown(`${step.description}\n\n`);
    if (relativeOutputs.length > 0) {
      tooltip.appendMarkdown(
        `${
          status.completed
            ? localize("已生成输出", "Generated outputs")
            : localize("目标输出", "Expected outputs")
        }：\n`,
      );
      relativeOutputs.forEach((entry) => tooltip.appendMarkdown(`- \`${entry}\`\n`));
    }
    item.tooltip = tooltip;
    return item;
  }

  private createUtilityItem(command: UtilityCommand): vscode.TreeItem {
    const item = new vscode.TreeItem(
      command.title,
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = command.description;
    item.command = {
      command: command.command,
      title: command.title,
    };
    item.iconPath = new vscode.ThemeIcon(command.iconId);
    item.contextValue = "patchflow.utility";
    return item;
  }

  private createInfoItem(label: string, description?: string): vscode.TreeItem {
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    if (description) {
      item.description = description;
      item.tooltip = description;
    }
    item.iconPath = new vscode.ThemeIcon("info");
    return item;
  }

  private createFullPipelineItem(): vscode.TreeItem {
    const item = new vscode.TreeItem(
      localize("🚀 全流程分析", "🚀 Full Pipeline"),
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = localize(
      "一键运行完整 ChainSentry 流程",
      "Run the entire ChainSentry pipeline",
    );
    item.command = {
      command: "patchflow.runFullPipeline",
      title: localize("运行全流程", "Run full pipeline"),
    };
    item.tooltip = new vscode.MarkdownString(
      localize(
        "**全流程分析**\n\n顺序执行 CPG → API → 标签 → Query → Flow → 分析。",
        "**Full pipeline**\n\nRuns CPG → API → Label → Query → Flow → Analysis.",
      ),
    );
    item.iconPath = new vscode.ThemeIcon("rocket");
    item.contextValue = "patchflow.fullPipeline";
    return item;
  }

  private buildWorkflowGroups(): WorkflowGroup[] {
    return [
      {
        id: "cpg",
        label: localize("CPG 预处理", "CPG Preparation"),
        iconId: "database",
        description: localize(
          "CPG 构建 + API 预处理",
          "CPG generation & API preprocessing",
        ),
        stepIds: ["generateCpg", "exportApi", "cleanApi"],
      },
      {
        id: "labeling",
        label: localize("语义打标", "Semantic Labeling"),
        iconId: "edit",
        description: localize(
          "LLM 打标 + 查询生成",
          "LLM labeling & query generation",
        ),
        stepIds: ["labelMethods", "generateQueries"],
      },
      {
        id: "flows",
        label: localize("数据流分析", "Flow Preparation"),
        iconId: "git-merge",
        description: localize(
          "Flow 提取与清洗",
          "Flow extraction & cleaning",
        ),
        stepIds: ["extractFlows", "cleanFlows"],
      },
      {
        id: "analysis",
        label: localize("多 Agent 审查", "Multi-Agent Review"),
        iconId: "lightbulb",
        description: localize(
          "LLM 多 Agent 流程与审阅",
          "LLM decision agents & review",
        ),
        stepIds: ["analyzeFlows"],
      },
    ];
  }
}

function refreshTreeView() {
  treeProviderInstance?.refresh();
}

function refreshRiskTreeView() {
  riskTreeProviderInstance?.refresh();
}



type WorkflowStep = {
  id: string;
  title: string;
  description: string;
  command: string;
  output: (paths: ProjectPaths) => string | string[];
};

type UtilityCommand = {
  title: string;
  description: string;
  command: string;
  iconId: string;
};

type WorkflowGroup = {
  id: string;
  label: string;
  iconId: string;
  description?: string;
  stepIds: string[];
};

type StepStatus = {
  completed: boolean;
  outputs: string[];
};

type WorkflowStepCommandPayload = {
  stepId: string;
  title: string;
  commandId: string;
  status?: StepStatus;
  projectPath?: string;
};

const WORKFLOW_GROUPS: WorkflowGroup[] = [
  {
    id: "cpg",
    label: "CPG 预处理",
    iconId: "database",
    description: "CPG 构建 + API 预处理",
    stepIds: ["generateCpg", "exportApi", "cleanApi"],
  },
  {
    id: "labeling",
    label: "语义打标",
    iconId: "edit",
    description: "LLM 打标 + 查询生成",
    stepIds: ["labelMethods", "generateQueries"],
  },
  {
    id: "flows",
    label: "数据流分析",
    iconId: "git-merge",
    description: "Flow 提取与清洗",
    stepIds: ["extractFlows", "cleanFlows"],
  },
  {
    id: "analysis",
    label: "多 Agent 审查",
    iconId: "lightbulb",
    description: "LLM 多 Agent 流程与审阅",
    stepIds: ["analyzeFlows"],
  },
];

const WORKFLOW_STEPS: WorkflowStep[] = [
  {
    id: "generateCpg",
    title: localize("生成 CPG", "Generate CPG"),
    description: localize(
      "使用系统已安装的 joern-parse 构建 CPG",
      "Build CPG via joern-parse installed on your system",
    ),
    command: "patchflow.generateCpg",
    output: (paths) => paths.cpgPath,
  },
  {
    id: "exportApi",
    title: localize("导出 API JSON", "Export API JSON"),
    description: localize(
      "调用 export_api.sc 将 CPG 转为方法列表",
      "Run export_api.sc to convert the CPG into a method list",
    ),
    command: "patchflow.exportApi",
    output: (paths) => paths.apiPath,
  },
  {
    id: "cleanApi",
    title: localize("清洗 API JSON", "Clean API JSON"),
    description: localize(
      "运行 clean_api_json.py 过滤噪声条目",
      "Execute clean_api_json.py to filter noisy entries",
    ),
    command: "patchflow.cleanApi",
    output: (paths) => paths.cleanApiPath,
  },
  {
    id: "labelMethods",
    title: localize("方法打标", "Label Methods"),
    description: localize(
      "调用 LLM 为方法添加 Source/Sink/Neutral 标签",
      "Call LLM to label methods as Source/Sink/Neutral",
    ),
    command: "patchflow.labelMethods",
    output: (paths) => paths.labelsPath,
  },
  {
    id: "generateQueries",
    title: localize("生成查询脚本", "Generate Queries"),
    description: localize(
      "基于标签生成 Joern dataflow 查询",
      "Generate Joern dataflow queries from labels",
    ),
    command: "patchflow.generateQueries",
    output: (paths) => paths.queryPath,
  },
  {
    id: "extractFlows",
    title: localize("提取数据流", "Extract Flows"),
    description: localize(
      "运行生成的查询脚本导出 flows JSON",
      "Run generated queries to export flows JSON",
    ),
    command: "patchflow.extractFlows",
    output: (paths) => paths.flowPath,
  },
  {
    id: "cleanFlows",
    title: localize("清洗数据流", "Clean Flows"),
    description: localize(
      "去噪 flow JSON，输出 *_clean_flows.json",
      "Denoise flow JSON, output *_clean_flows.json",
    ),
    command: "patchflow.cleanFlows",
    output: (paths) => paths.cleanFlowPath,
  },
  {
    id: "analyzeFlows",
    title: localize("Flow LLM 分析", "Flow LLM Analysis"),
    description: localize(
      "对 clean flows 运行 LLM pipeline",
      "Run the LLM pipeline on clean flows",
    ),
    command: "patchflow.analyzeFlows",
    output: (paths) => paths.flowAnalysisPath,
  },
];

const UTILITY_COMMANDS: UtilityCommand[] = [
  {
    title: localize("全流程分析", "Run Full Pipeline"),
    description: localize(
      "一键运行完整 ChainSentry 流程",
      "Execute the entire ChainSentry pipeline",
    ),
    command: "patchflow.runFullPipeline",
    iconId: "rocket",
  },
  {
    title: localize("打开设置", "Open Settings"),
    description: localize(
      "配置 joern 路径、输出目录等",
      "Configure joern paths, output directories, etc.",
    ),
    command: "patchflow.openSettings",
    iconId: "gear",
  },
  {
    title: localize("查看日志", "Show Output"),
    description: localize(
      "打开 ChainSentry 输出面板",
      "Open the ChainSentry output channel",
    ),
    command: "patchflow.showOutput",
    iconId: "output",
  },
];





async function runLabelMethods(args: {
  inputPath: string;
  outputPath: string;
  apiBase: string;
  apiKey: string;
  model: string;
  maxConcurrency: number;
  mockMode: boolean;
}): Promise<void> {
  const channel = ensureOutputChannel();
  channel.appendLine(
    `[Patchflow] 方法打标：输入 ${args.inputPath} → 输出 ${args.outputPath}（${
      args.mockMode ? "模拟模式" : args.model
    }）`,
  );

  const fileContent = await fs.readFile(args.inputPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileContent);
  } catch (error) {
    throw new Error("输入文件不是合法 JSON，请检查 *.clean.json 是否正确。");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("输入 JSON 需为方法对象数组。");
  }

  const methods: MethodRecord[] = parsed.map((entry, index) =>
    entry && typeof entry === "object"
      ? (entry as MethodRecord)
      : { name: `method_${index}` },
  );

  const total = methods.length;
  if (total === 0) {
    vscode.window.showWarningMessage("输入文件没有方法记录，跳过打标。");
    return;
  }

  const concurrency = Math.max(1, Math.floor(args.maxConcurrency));
  const client = args.mockMode
    ? undefined
    : new OpenAI({
        apiKey: args.apiKey,
        baseURL: args.apiBase,
      });

  await fs.mkdir(path.dirname(args.outputPath), { recursive: true });

  const results = await vscode.window.withProgress<LabeledMethod[]>(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Patchflow: 方法打标进行中",
      cancellable: false,
    },
    async (progress) => {
      progress.report({ message: `0 / ${total}` });
      let completed = 0;

      const pending: Promise<void>[] = [];
      const output: LabeledMethod[] = new Array(total);
      let cursor = 0;

      const worker = async () => {
        while (true) {
          const current = cursor++;
          if (current >= total) {
            break;
          }
          const method = methods[current];
          try {
            const labeled = args.mockMode
              ? createMockLabel(method, current)
              : await classifyWithClient({
                  client: client as OpenAI,
                  model: args.model,
                  method,
                });
            output[current] = labeled;
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            channel.appendLine(
              `[Patchflow][warn] 第 ${current + 1} 个方法打标失败，已回退 Neutral：${message}`,
            );
            output[current] = {
              ...method,
              role: "Neutral",
              roleExplanation: `error: ${message}`,
            };
          } finally {
            completed += 1;
            if (completed % Math.max(1, Math.floor(total / 10)) === 0) {
              channel.appendLine(
                `[Patchflow] 进度：${completed} / ${total} (${Math.round(
                  (completed / total) * 100,
                )}%)`,
              );
            }
            progress.report({ message: `${completed} / ${total}` });
          }
        }
      };

      for (let i = 0; i < Math.min(concurrency, total); i += 1) {
        pending.push(worker());
      }

      await Promise.all(pending);
      return output;
    },
  );

  await fs.writeFile(args.outputPath, JSON.stringify(results, null, 2), "utf-8");
  channel.appendLine(`[Patchflow] 打标完成，结果已写入 ${args.outputPath}`);
  vscode.window.showInformationMessage(
    `方法打标完成：${path.basename(args.outputPath)}`,
  );
}

async function generateCpgCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }
  const paths = getProjectPaths(workspaceFolder);

  try {
    await runJoernParse({ workspaceFolder, caseId: paths.caseId });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`生成 CPG 失败：${message}`);
  }
}

async function generateQueriesCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }
  const paths = getProjectPaths(workspaceFolder);

  const config = vscode.workspace.getConfiguration("patchflow");
  const templatePathSetting =
    config.get<string>("queryTemplatePath", "queries/TEMPLATE.sc") ??
    "queries/TEMPLATE.sc";
  const channel = ensureOutputChannel();

  try {
    const template = await loadQueryTemplate(
      templatePathSetting,
      paths.projectPath,
    );
    await fs.mkdir(paths.queryDir, { recursive: true });
    await ensureFileExistsOrError(
      paths.labelsPath,
      `未找到标签文件：${paths.labelsPath}。请先运行 “方法打标”。`,
    );

    channel.appendLine(
      `[Patchflow] 读取标签文件：${path.relative(paths.projectPath, paths.labelsPath)}`,
    );
    const records = await readLabelRecords(paths.labelsPath);
    const { sources, sinks } = collectRoleSets(records);

    channel.appendLine(
      `[Patchflow] sources: ${sources.size}, sinks: ${sinks.size}`,
    );
    if (sources.size === 0) {
      channel.appendLine(
        `[Patchflow][warn] 没有 Source，生成的正则将匹配空集。`,
      );
    }
    if (sinks.size === 0) {
      channel.appendLine(`[Patchflow][warn] 没有 Sink，生成的正则将匹配空集。`);
    }

    const sourceRegex = buildRegex(sources);
    const sinkRegex = buildRegex(sinks);
    const filled = fillQueryTemplate(template, sourceRegex, sinkRegex);
    const annotated = annotateQueryHeader(filled, paths.caseId);
    await fs.writeFile(paths.queryPath, annotated, "utf-8");
    channel.appendLine(
      `[Patchflow] 已生成查询：${path.relative(paths.projectPath, paths.queryPath)}`,
    );

    vscode.window.showInformationMessage(
      `查询脚本生成完成：${path.basename(paths.queryPath)}`,
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`生成查询失败：${message}`);
    channel.appendLine(`[Patchflow][error] ${message}`);
  }
}

async function extractFlowsCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }
  const paths = getProjectPaths(workspaceFolder);

  try {
    await ensureFileExistsOrError(
      paths.cpgPath,
      `未找到 CPG 文件：${paths.cpgPath}。请先运行 “生成 CPG”。`,
    );
    await ensureFileExistsOrError(
      paths.queryPath,
      `未找到查询脚本：${paths.queryPath}。请先运行 “生成查询脚本”。`,
    );
    await fs.mkdir(paths.flowDir, { recursive: true });

    await runExtractFlows({
      projectPath: paths.projectPath,
      cpgPath: paths.cpgPath,
      queryPath: paths.queryPath,
      outputPath: paths.flowPath,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`数据流提取失败：${message}`);
  }
}

async function cleanFlowsCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }
  const paths = getProjectPaths(workspaceFolder);

  try {
    await ensureFileExistsOrError(
      paths.flowPath,
      `未找到数据流文件：${paths.flowPath}。请先运行 “提取数据流”。`,
    );
    await runCleanFlows({
      inputPath: paths.flowPath,
      outputPath: paths.cleanFlowPath,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`数据流清洗失败：${message}`);
  }
}

async function analyzeFlowsCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }
  const paths = getProjectPaths(workspaceFolder);

  const config = vscode.workspace.getConfiguration("patchflow");
  const stored = getStoredLabelConfig();
  if (!stored.apiBase || !stored.apiKey || !stored.model) {
    const action = "打开 LLM 配置面板";
    const picked = await vscode.window.showErrorMessage(
      "请先在左侧「LLM 配置」面板中保存 API Base / Model / Key。",
      action,
    );
    if (picked === action) {
      await vscode.commands.executeCommand("workbench.view.extension.patchflow");
      await vscode.commands.executeCommand("patchflowConfig.focus");
    }
    return;
  }

  const model = stored.model;
  const maxConcurrency =
    config.get<number>("flowAnalysisMaxConcurrency", 10) ?? 10;
  const maxRetries = config.get<number>("flowAnalysisMaxRetries", 3) ?? 3;

  try {
    await ensureFileExistsOrError(
      paths.cleanFlowPath,
      `未找到 clean flow 文件：${paths.cleanFlowPath}。请先运行 “清洗数据流”。`,
    );
    await fs.mkdir(paths.flowAnalysisDir, { recursive: true });

    const client = new OpenAI({
      apiKey: stored.apiKey,
      baseURL: stored.apiBase,
    });

    await runFlowAnalysis({
      inputPath: paths.cleanFlowPath,
      outputPath: paths.flowAnalysisPath,
      model,
      client,
      maxConcurrency,
      maxRetries,
    });
    refreshRiskTreeView();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`Flow 分析失败：${message}`);
  }
}

async function runFullPipelineCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  const channel = ensureOutputChannel();
  channel.appendLine("[Patchflow] ===== 开始全流程分析 =====");

  const steps: { title: string; action: (ctx: WorkspaceContext) => Promise<void> }[] =
    [
      { title: "生成 CPG", action: performGenerateCpg },
      { title: "导出 API JSON", action: performExportApi },
      { title: "清洗 API JSON", action: performCleanApi },
      { title: "方法打标", action: performLabelMethods },
      { title: "生成查询脚本", action: performGenerateQueries },
      { title: "提取数据流", action: performExtractFlows },
      { title: "清洗数据流", action: performCleanFlows },
      { title: "Flow LLM 分析", action: performAnalyzeFlows },
    ];

  for (const step of steps) {
    channel.appendLine(`[Patchflow] >>> ${step.title}`);
    try {
      await step.action(ctx);
      refreshTreeView();
    } catch (error) {
      const message = formatErrorMessage(error);
      channel.appendLine(`[Patchflow][error] ${step.title} 失败：${message}`);
      vscode.window.showErrorMessage(`${step.title} 失败：${message}`);
      return;
    }
  }

  channel.appendLine("[Patchflow] ===== 全流程完成 =====");
  vscode.window.showInformationMessage("Patchflow 全流程完成🎉");
}

async function exportApiCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }
  const paths = getProjectPaths(workspaceFolder);
  await fs.mkdir(paths.apiDir, { recursive: true });
  try {
    await ensureFileExistsOrError(
      paths.cpgPath,
      `未找到 CPG 文件：${paths.cpgPath}。请先运行 “生成 CPG”。`,
    );
    await runExportApi({
      projectPath: paths.projectPath,
      cpgPath: paths.cpgPath,
      outputPath: paths.apiPath,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`导出 API 失败：${message}`);
  }
}

async function cleanApiCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }

  const paths = getProjectPaths(workspaceFolder);
  await fs.mkdir(paths.apiDir, { recursive: true });

  try {
    await ensureFileExistsOrError(
      paths.apiPath,
      `未找到 API JSON：${paths.apiPath}。请先运行 “导出 API JSON”。`,
    );
    await runCleanApi({
      projectPath: paths.projectPath,
      apiDir: paths.apiDir,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`清洗 API 失败：${message}`);
  }
}

async function openSettingsCommand() {
  await vscode.commands.executeCommand(
    "workbench.action.openSettings",
    "patchflow",
  );
}

function showOutputCommand() {
  getOutputChannel().show(true);
}

async function labelMethodsCommand() {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }
  const paths = getProjectPaths(workspaceFolder);

  const config = vscode.workspace.getConfiguration("patchflow");
  const maxConcurrency = config.get<number>("labelMaxConcurrency", 30) ?? 30;
  const mockMode = config.get<boolean>("labelMockMode", false) ?? false;
  const stored = getStoredLabelConfig();
  if (!stored.apiBase || !stored.apiKey || !stored.model) {
    const action = "打开 LLM 配置面板";
    const picked = await vscode.window.showErrorMessage(
      "请先在左侧「LLM 配置」面板中保存 API Base / Model / Key。",
      action,
    );
    if (picked === action) {
      await vscode.commands.executeCommand("workbench.view.extension.patchflow");
      await vscode.commands.executeCommand("patchflowConfig.focus");
    }
    return;
  }

  try {
    await ensureFileExistsOrError(
      paths.cleanApiPath,
      `未找到清洗后的 API JSON：${paths.cleanApiPath}。请先运行 “清洗 API JSON”。`,
    );
    await fs.mkdir(paths.labelsDir, { recursive: true });
    await runLabelMethods({
      inputPath: paths.cleanApiPath,
      outputPath: paths.labelsPath,
      apiBase: stored.apiBase,
      apiKey: stored.apiKey,
      model: stored.model,
      maxConcurrency: Math.max(1, Math.floor(maxConcurrency)),
      mockMode,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`方法打标失败：${message}`);
  }
}

async function executeWorkflowStepCommand(
  payload?: WorkflowStepCommandPayload,
): Promise<void> {
  if (!payload?.commandId || !payload.stepId) {
    vscode.window.showWarningMessage("无法执行：缺少流程节点信息。");
    return;
  }
  const status = payload.status;
  if (status?.completed && status.outputs.length > 0) {
    const relativeOutputs = payload.projectPath
      ? status.outputs
          .map((output) =>
            path.relative(payload.projectPath as string, output),
          )
          .filter((entry) => entry && entry !== ".")
      : status.outputs;
    const firstOutput = relativeOutputs[0] ?? status.outputs[0];
    const confirm = await vscode.window.showWarningMessage(
      `${payload.title ?? "该流程"} 的产物已存在（${firstOutput ?? "目标文件"}）。要重新生成吗？`,
      { modal: true },
      "重新运行",
      "取消",
    );
    if (confirm !== "重新运行") {
      return;
    }
  }
  try {
    await vscode.commands.executeCommand(payload.commandId);
    refreshTreeView();
  } catch (error) {
    const message = formatErrorMessage(error);
    vscode.window.showErrorMessage(`执行流程失败：${message}`);
  }
}

export function activate(context: vscode.ExtensionContext) {
  initExtensionContext(context);
  const treeProvider = new PatchflowTreeProvider();
  const riskProvider = new FlowReviewTreeProvider();
  riskTreeProviderInstance = riskProvider;
  const configProvider = new PatchflowConfigProvider();
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "patchflow.generateCpg",
      generateCpgCommand,
    ),
    vscode.commands.registerCommand("patchflow.exportApi", exportApiCommand),
    vscode.commands.registerCommand("patchflow.cleanApi", cleanApiCommand),
    vscode.commands.registerCommand(
      "patchflow.generateQueries",
      generateQueriesCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.extractFlows",
      extractFlowsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.cleanFlows",
      cleanFlowsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.analyzeFlows",
      analyzeFlowsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.runFullPipeline",
      runFullPipelineCommand,
    ),
    vscode.commands.registerCommand("patchflow.labelMethods", labelMethodsCommand),
    vscode.commands.registerCommand(
      "patchflow.openSettings",
      openSettingsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.showOutput",
      showOutputCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.executeWorkflowStep",
      executeWorkflowStepCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.openFlowLocation",
      openFlowLocationCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.editFlowNote",
      editFlowNoteCommand,
    ),
    vscode.window.registerTreeDataProvider("patchflowOverview", treeProvider),
    vscode.window.registerWebviewViewProvider(
      "patchflowConfig",
      configProvider,
    ),
    vscode.window.registerTreeDataProvider("patchflowRiskReview", riskProvider),
  );
}

export function deactivate() {}
