import * as vscode from "vscode";

export type Locale = "zh" | "en";

let cachedLocale: Locale | undefined;
let localeListenerAttached = false;

function detectLocale(): Locale {
  const config = vscode.workspace.getConfiguration("patchflow");
  const preference = config
    .get<string>("locale", "auto")
    ?.toLowerCase()
    .trim();
  if (preference === "en" || preference === "english") {
    return "en";
  }
  if (
    preference === "zh" ||
    preference === "zh-cn" ||
    preference === "chinese"
  ) {
    return "zh";
  }
  const envLanguage = vscode.env.language?.toLowerCase() ?? "";
  if (envLanguage.startsWith("en")) {
    return "en";
  }
  return "zh";
}

export function getLocale(): Locale {
  if (!localeListenerAttached) {
    localeListenerAttached = true;
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("chainsentry.locale")) {
        cachedLocale = detectLocale();
      }
    });
  }
  if (!cachedLocale) {
    cachedLocale = detectLocale();
  }
  return cachedLocale;
}

export function localize(zh: string, en: string): string {
  return getLocale() === "zh" ? zh : en;
}

export function localizeWithParams(
  zhTemplate: string,
  enTemplate: string,
  params: Record<string, string | number>,
): string {
  const template = getLocale() === "zh" ? zhTemplate : enTemplate;
  return Object.entries(params).reduce(
    (text, [key, value]) =>
      text.replace(new RegExp(`\\{${key}\\}`, "g"), String(value)),
    template,
  );
}
