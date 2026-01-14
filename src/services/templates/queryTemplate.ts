import * as path from "path";
import { promises as fs } from "fs";
import { DEFAULT_QUERY_TEMPLATE } from "../../defaultQueryTemplate";
import { getExtensionContext, pathExists } from "../../context";

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function escapeScalaString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildRegex(names: Set<string>): string {
  if (names.size === 0) {
    return "(?!.)";
  }
  return Array.from(names)
    .sort()
    .map((name) => escapeRegex(name))
    .join("|");
}

export function annotateQueryHeader(content: string, caseId: string): string {
  const marker = "// queries/TEMPLATE.sc";
  const replacement = `// queries/${caseId}.sc`;
  if (content.includes(marker)) {
    return content.replace(marker, replacement);
  }
  return content;
}

export async function loadQueryTemplate(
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
