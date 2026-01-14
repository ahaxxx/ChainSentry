import * as vscode from "vscode";
import * as path from "path";
import { promises as fs } from "fs";
import OpenAI from "openai";

import {
  ensureFileExistsOrError,
  getStoredLabelConfig,
  WorkspaceContext,
} from "../../context";
import { localize, localizeWithParams } from "../../i18n";
import { ensureOutputChannel } from "../../utils/output";
import {
  annotateQueryHeader,
  buildRegex,
  escapeScalaString,
  loadQueryTemplate,
} from "../templates/queryTemplate";
import { collectRoleSets, readLabelRecords } from "../../models/methods";
import { runLabelMethods } from "../labeling/methodLabeler";
import {
  runJoernParse,
  runExportApi,
  runCleanApi,
  runExtractFlows,
} from "../../pipeline/executors";
import { runCleanFlows } from "../../flows/cleaner";
import { runFlowAnalysis } from "../../flows/analysis";

const BRAND_NAME = "ChainSentry";
const LOG_PREFIX = `[${BRAND_NAME}]`;

export async function performGenerateCpg(ctx: WorkspaceContext): Promise<void> {
  await runJoernParse({
    workspaceFolder: ctx.workspaceFolder,
    caseId: ctx.paths.caseId,
  });
}

export async function performExportApi(ctx: WorkspaceContext): Promise<void> {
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

export async function performCleanApi(ctx: WorkspaceContext): Promise<void> {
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

export async function performLabelMethods(ctx: WorkspaceContext): Promise<void> {
  const { paths } = ctx;
  const config = vscode.workspace.getConfiguration("patchflow");
  const maxConcurrency = config.get<number>("labelMaxConcurrency", 30) ?? 30;
  const maxRetries = config.get<number>("labelMaxRetries", 3) ?? 3;
  const requestTimeoutMs =
    config.get<number>("labelRequestTimeoutMs", 60_000) ?? 60_000;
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
    throw new Error(localize("缺少 LLM 配置", "LLM configuration is missing"));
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
    maxRetries: Math.max(1, Math.floor(maxRetries)),
    requestTimeoutMs: Math.max(1_000, Math.floor(requestTimeoutMs)),
    mockMode,
  });
}

export async function performGenerateQueries(
  ctx: WorkspaceContext,
): Promise<void> {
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

export async function performExtractFlows(ctx: WorkspaceContext): Promise<void> {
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

export async function performCleanFlows(ctx: WorkspaceContext): Promise<void> {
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

export async function performAnalyzeFlows(
  ctx: WorkspaceContext,
): Promise<void> {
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
  const requestTimeoutMs =
    config.get<number>("flowAnalysisRequestTimeoutMs", 180_000) ?? 180_000;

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
    requestTimeoutMs: Math.max(5_000, Math.floor(requestTimeoutMs)),
  });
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
  return content;
}

function fillQueryTemplate(
  template: string,
  sourceRegex: string,
  sinkRegex: string,
): string {
  const sourceSection = [
    `val sourceRegex = "${escapeScalaString(sourceRegex)}"`,
    "val source = cpg.method.name(sourceRegex)",
  ].join("\n");
  const sinkSection = [
    `val sinkRegex = "${escapeScalaString(sinkRegex)}"`,
    "val sink = cpg.method.name(sinkRegex)",
  ].join("\n");
  const sanitizerSection = ["def isSanitizedPath(path: Any): Boolean = false"].join(
    "\n",
  );

  const sourcePattern =
    /\/\/\s*\{\{SOURCE\}\}[\s\S]*?(?=\/\/\s*\{\{SINK\}\}|\/\/\s*===)/;
  const sinkPattern =
    /\/\/\s*\{\{SINK\}\}[\s\S]*?(?=\/\/\s*\{\{SANITIZER\}\}|\/\/\s*===)/;
  const sanitizerPattern = /\/\/\s*\{\{SANITIZER\}\}[\s\S]*?(?=\/\/\s*===)/;

  let result = replaceTemplateSection(
    template,
    "// {{SOURCE}}",
    `${sourceSection}\n`,
    sourcePattern,
  );
  result = replaceTemplateSection(
    result,
    "// {{SINK}}",
    `${sinkSection}\n`,
    sinkPattern,
  );
  result = replaceTemplateSection(
    result,
    "// {{SANITIZER}}",
    `${sanitizerSection}\n`,
    sanitizerPattern,
  );
  return result;
}
