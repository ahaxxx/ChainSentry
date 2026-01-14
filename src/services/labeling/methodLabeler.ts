import * as path from "path";
import { promises as fs } from "fs";
import * as vscode from "vscode";
import { createHash } from "crypto";
import OpenAI from "openai";

import { CLASSIFIER_PROMPT_TEMPLATE } from "../../prompts";
import { localize, localizeWithParams } from "../../i18n";
import { extractMessageContent, stripCodeFence } from "../../utils/openaiHelpers";
import { ensureOutputChannel } from "../../utils/output";
import { MethodRecord, RoleLabel } from "../../models/methods";

export type RunLabelMethodsArgs = {
  inputPath: string;
  outputPath: string;
  apiBase: string;
  apiKey: string;
  model: string;
  maxConcurrency: number;
  maxRetries: number;
  requestTimeoutMs: number;
  mockMode: boolean;
};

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

export function parseModelOutput(content: string): {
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
      ? ROLE_VALUES.find((entry) => entry.toLowerCase() === roleValue.toLowerCase())
      : undefined;

  const role: RoleLabel = normalizedRole ?? "Neutral";
  const explanation =
    typeof explanationValue === "string" && explanationValue.trim().length > 0
      ? explanationValue.trim()
      : "模型未提供解释";

  return { role, explanation };
}

export function createMockLabel(method: MethodRecord, index: number): LabeledMethod {
  const seed = `${method.fullName ?? method.name ?? "method"}#${index}`;
  const digest = createHash("sha256").update(seed).digest("hex");
  const choice = ROLE_VALUES[parseInt(digest.slice(0, 2), 16) % ROLE_VALUES.length];
  return {
    ...method,
    role: choice,
    roleExplanation: `[mock] deterministic output for ${seed}`,
  };
}

export async function classifyWithClient(args: {
  client: OpenAI;
  model: string;
  method: MethodRecord;
  requestTimeoutMs: number;
}): Promise<LabeledMethod> {
  const prompt = formatClassifierPrompt(args.method);
  const controller = new AbortController();
  const timeoutMs = Math.max(1_000, Math.floor(args.requestTimeoutMs));
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await args.client.chat.completions.create(
      {
        model: args.model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
      },
      { signal: controller.signal },
    );
    const rawContent = extractMessageContent(response.choices?.[0]?.message?.content);
    if (!rawContent) {
      throw new Error(localize("LLM 返回空响应", "LLM returned empty response"));
    }
    const { role, explanation } = parseModelOutput(rawContent);
    return {
      ...args.method,
      role,
      roleExplanation: explanation,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      const seconds = Math.round(timeoutMs / 1000);
      throw new Error(
        localizeWithParams(
          "方法打标请求超时（超过 {seconds} 秒）",
          "Method labeling request timed out (>{seconds} seconds)",
          { seconds },
        ),
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function runLabelMethods(args: RunLabelMethodsArgs): Promise<void> {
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
          let labeled: LabeledMethod | undefined;
          let attempt = 0;
          while (!labeled && attempt < args.maxRetries) {
            attempt += 1;
            try {
              labeled = args.mockMode
                ? createMockLabel(method, current)
                : await classifyWithClient({
                    client: client as OpenAI,
                    model: args.model,
                    method,
                    requestTimeoutMs: args.requestTimeoutMs,
                  });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              channel.appendLine(
                `[Patchflow][warn] 第 ${current + 1} 个方法打标失败（尝试 ${attempt}/${args.maxRetries}）：${message}`,
              );
              if (attempt >= args.maxRetries) {
                output[current] = {
                  ...method,
                  role: "Neutral",
                  roleExplanation: `error: ${message}`,
                };
              } else {
                await new Promise((resolve) =>
                  setTimeout(resolve, Math.min(2000 * attempt, 8000)),
                );
              }
            }
          }
          if (labeled) {
            output[current] = labeled;
          }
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
