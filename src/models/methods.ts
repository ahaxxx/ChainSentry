import { promises as fs } from "fs";

export type MethodRecord = {
  name?: string;
  fullName?: string;
  signature?: string;
  snippet?: string;
  calls?: string[];
  role?: string;
  roleExplanation?: string;
  [key: string]: unknown;
};

export type RoleLabel = "Source" | "Sink" | "Neutral";

export async function readLabelRecords(
  filePath: string,
): Promise<MethodRecord[]> {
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

export function collectRoleSets(records: MethodRecord[]): {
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
