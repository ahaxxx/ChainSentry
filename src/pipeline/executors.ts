import * as vscode from "vscode";
import { spawn } from "child_process";
import * as path from "path";
import { promises as fs } from "fs";
import { ensureOutputChannel } from "../utils/output";
import {
  getExtensionContext,
  getProjectPaths,
  ProjectPaths,
} from "../context";
import { localize, localizeWithParams } from "../i18n";

const BRAND_NAME = "ChainSentry";
const LOG_PREFIX = `[${BRAND_NAME}]`;

type RunJoernParseArgs = {
  workspaceFolder: vscode.WorkspaceFolder;
  caseId: string;
};

type RunExportApiArgs = {
  projectPath: string;
  cpgPath: string;
  outputPath: string;
};

type RunCleanApiArgs = {
  projectPath: string;
  apiDir: string;
};

type RunExtractFlowsArgs = {
  projectPath: string;
  cpgPath: string;
  queryPath: string;
  outputPath: string;
};

export async function runJoernParse(
  args: RunJoernParseArgs,
): Promise<ProjectPaths> {
  const config = vscode.workspace.getConfiguration("patchflow");
  const joernBinary =
    config.get<string>("joernBinary", "joern-parse") ?? "joern-parse";
  const joernArgsSetting = config.get<unknown>("joernArgs", []);
  const additionalArgs = Array.isArray(joernArgsSetting)
    ? joernArgsSetting.filter((value): value is string => typeof value === "string")
    : [];

  const channel = ensureOutputChannel();
  const workspacePath = args.workspaceFolder.uri.fsPath;
  const paths = getProjectPaths(args.workspaceFolder);
  const outputPath = paths.cpgPath;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  channel.appendLine(
    `${LOG_PREFIX} joern-parse (${args.caseId}): ${workspacePath} -> ${outputPath}`,
  );

  await runChildProcess({
    command: joernBinary,
    args: [...additionalArgs, workspacePath, "-o", outputPath],
    cwd: workspacePath,
    description: "joern-parse",
    channel,
  });

  vscode.window.showInformationMessage(
    localizeWithParams(
      "CPG 生成完成：{file}",
      "CPG generation complete: {file}",
      { file: path.basename(outputPath) },
    ),
  );
  return paths;
}

export async function runExportApi(args: RunExportApiArgs): Promise<void> {
  const config = vscode.workspace.getConfiguration("patchflow");
  const joernCli = config.get<string>("joernCli", "joern") ?? "joern";
  const scriptPath = resolveExtensionAsset(path.join("scripts", "export_api.sc"));
  await fs.mkdir(path.dirname(args.outputPath), { recursive: true });

  const channel = ensureOutputChannel();
  channel.appendLine(
    `${LOG_PREFIX} export_api: ${args.cpgPath} -> ${args.outputPath}`,
  );

  await runChildProcess({
    command: joernCli,
    args: ["--script", scriptPath],
    cwd: args.projectPath,
    env: {
      ...process.env,
      JOERN_SCRIPT_PARAMETERS: `cpg=${args.cpgPath},out=${args.outputPath}`,
    },
    description: "joern --script export_api.sc",
    channel,
  });

  vscode.window.showInformationMessage(
    localizeWithParams(
      "API 导出完成：{file}",
      "API export complete: {file}",
      { file: path.basename(args.outputPath) },
    ),
  );
}

export async function runCleanApi(args: RunCleanApiArgs): Promise<void> {
  const config = vscode.workspace.getConfiguration("patchflow");
  const pythonBinary =
    config.get<string>("pythonBinary", "python3") ?? "python3";
  const scriptPath = resolveExtensionAsset(
    path.join("scripts", "clean_api_json.py"),
  );

  const channel = ensureOutputChannel();
  channel.appendLine(
    `${LOG_PREFIX} clean_api_json.py --api-dir ${path.relative(args.projectPath, args.apiDir)}`,
  );

  await runChildProcess({
    command: pythonBinary,
    args: [scriptPath, "--api-dir", args.apiDir],
    cwd: args.projectPath,
    description: "clean_api_json.py",
    channel,
  });

  vscode.window.showInformationMessage(
    localize("API 清洗完成。", "API cleaning complete."),
  );
}

export async function runExtractFlows(
  args: RunExtractFlowsArgs,
): Promise<void> {
  const config = vscode.workspace.getConfiguration("patchflow");
  const joernCli = config.get<string>("joernCli", "joern") ?? "joern";

  await fs.mkdir(path.dirname(args.outputPath), { recursive: true });

  const channel = ensureOutputChannel();
  channel.appendLine(
    `${LOG_PREFIX} joern --script ${args.queryPath} (cpg=${args.cpgPath}, out=${args.outputPath})`,
  );

  await runChildProcess({
    command: joernCli,
    args: ["--script", args.queryPath],
    cwd: args.projectPath,
    env: {
      ...process.env,
      JOERN_SCRIPT_PARAMETERS: `cpg=${args.cpgPath},out=${args.outputPath}`,
    },
    description: "joern --script (flows)",
    channel,
  });

  vscode.window.showInformationMessage(
    localizeWithParams(
      "数据流提取完成：{file}",
      "Flow extraction complete: {file}",
      { file: path.basename(args.outputPath) },
    ),
  );
}

function resolveExtensionAsset(relativePath: string): string {
  const context = getExtensionContext();
  if (!context) {
    throw new Error("扩展上下文尚未初始化，无法定位脚本文件。");
  }
  return context.asAbsolutePath(relativePath);
}

async function runChildProcess(args: {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  description: string;
  channel: vscode.OutputChannel;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(args.command, args.args, {
      cwd: args.cwd,
      env: args.env,
    });

    child.stdout.on("data", (data: Buffer) => args.channel.append(data.toString()));
    child.stderr.on("data", (data: Buffer) => args.channel.append(data.toString()));
    child.on("error", (error: Error) => {
      args.channel.appendLine(
        `${LOG_PREFIX}[error] ${localizeWithParams(
          "{description} 失败：{message}",
          "{description} failed: {message}",
          { description: args.description, message: error.message },
        )}`,
      );
      reject(error);
    });
    child.on("close", (code: number | null) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            localizeWithParams(
              "{description} 退出码 {code}，请查看输出日志。",
              "{description} exited with code {code}, check output channel.",
              { description: args.description, code: code ?? "unknown" },
            ),
          ),
        );
      }
    });
  });
}
