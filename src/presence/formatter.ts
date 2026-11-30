import {
  type DiscordActivity,
  type DiscordActivityButton,
  sanitizeDiscordButtons,
} from "../discord/ipc-client.ts";
import type { CordPresenceSettings } from "../settings/types";

export interface TemplateVariables {
  file: string;
  filename: string;
  ext: string;
  vault: string;
  folder: string;
  words: string;
  chars: string;
  heading: string;
  mode: string;
}

export interface FileContext {
  path: string;
  basename: string;
  extension: string;
  tags: string[];
  words?: number;
  chars?: number;
  heading?: string;
  mode?: string;
  frontmatterHidden?: boolean;
  frontmatterDetails?: string;
  frontmatterState?: string;
}

export interface ActivityBuildInput {
  settings: CordPresenceSettings;
  vaultName: string;
  file: FileContext | null;
  isIdle: boolean;
  timestampMs: number;
  idleStartMs?: number;
}

/**
 * Counts words and characters in note text for template tokens.
 */
export function countWordsAndChars(content: string): { words: number; chars: number } {
  const chars = content.length;
  const trimmed = content.trim();
  if (!trimmed) {
    return { words: 0, chars };
  }
  const words = trimmed.split(/\s+/).length;
  return { words, chars };
}

/**
 * Splits a comma- or newline-delimited setting value into trimmed non-empty items.
 */
export function parseListSetting(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Normalizes a tag by removing leading '#' characters and lowercasing.
 */
export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").toLowerCase();
}

/**
 * Normalizes a vault-relative folder path for consistent prefix matching.
 */
export function normalizeFolderPath(folderPath: string): string {
  return folderPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * Extracts per-note CordPresence overrides from parsed YAML frontmatter.
 */
export function extractFrontmatterOverrides(
  frontmatter: Record<string, unknown> | undefined
): {
  hidden: boolean;
  details?: string;
  state?: string;
} {
  if (!frontmatter) {
    return { hidden: false };
  }

  const rawPresence = frontmatter["cord-presence"];
  const hidden =
    rawPresence === false ||
    (typeof rawPresence === "string" &&
      ["false", "off", "hide", "hidden", "none"].includes(rawPresence.trim().toLowerCase()));

  const rawStatus = frontmatter["cord-status"];
  const details =
    typeof rawStatus === "string" && rawStatus.trim().length > 0
      ? rawStatus.trim()
      : undefined;

  const rawState = frontmatter["cord-state"];
  const state =
    typeof rawState === "string" && rawState.trim().length > 0
      ? rawState.trim()
      : undefined;

  return { hidden, details, state };
}

/**
 * Determines whether a note matches the configured folder or tag privacy blocklist,
 * or explicitly hides itself via frontmatter.
 */
export function isFileBlockedByPrivacy(
  file: FileContext | null,
  ignoredFoldersRaw: string,
  ignoredTagsRaw: string
): boolean {
  if (!file) {
    return false;
  }

  if (file.frontmatterHidden) {
    return true;
  }

  const normalizedPath = file.path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
  const ignoredFolders = parseListSetting(ignoredFoldersRaw).map(normalizeFolderPath).filter(Boolean);

  for (const folder of ignoredFolders) {
    if (normalizedPath === folder || normalizedPath.startsWith(`${folder}/`)) {
      return true;
    }
  }

  const ignoredTags = new Set(parseListSetting(ignoredTagsRaw).map(normalizeTag).filter(Boolean));
  if (ignoredTags.size === 0) {
    return false;
  }

  for (const tag of file.tags) {
    if (ignoredTags.has(normalizeTag(tag))) {
      return true;
    }
  }

  return false;
}

/**
 * Computes template variables from the active file and vault settings.
 */
export function buildTemplateVariables(
  file: FileContext | null,
  vaultName: string,
  settings: Pick<CordPresenceSettings, "customVaultName" | "showFileExtension">
): TemplateVariables {
  const effectiveVault = settings.customVaultName.trim() || vaultName;

  if (!file) {
    return {
      file: "",
      filename: "",
      ext: "",
      vault: effectiveVault,
      folder: "",
      words: "0",
      chars: "0",
      heading: "",
      mode: "Viewing",
    };
  }

  const normalizedPath = file.path.replace(/\\/g, "/");
  const lastSlash = normalizedPath.lastIndexOf("/");
  const folder = lastSlash >= 0 ? normalizedPath.slice(0, lastSlash) : "/";
  const displayFile =
    settings.showFileExtension && file.extension
      ? `${file.basename}.${file.extension}`
      : file.basename;

  return {
    file: displayFile,
    filename: file.basename,
    ext: file.extension,
    vault: effectiveVault,
    folder,
    words: String(file.words ?? 0),
    chars: String(file.chars ?? 0),
    heading: file.heading ?? "",
    mode: file.mode ?? "Editing",
  };
}

/**
 * Replaces `{{token}}` placeholders in a template string.
 */
export function renderTemplate(template: string, vars: TemplateVariables): string {
  return template.replace(
    /\{\{\s*(file|filename|ext|vault|folder|words|chars|heading|mode)\s*\}\}/g,
    (_, key: keyof TemplateVariables) => vars[key] ?? ""
  );
}

function buildConfiguredButtons(
  settings: CordPresenceSettings,
  vars: TemplateVariables
): DiscordActivityButton[] | undefined {
  return sanitizeDiscordButtons([
    {
      label: renderTemplate(settings.button1Label, vars),
      url: settings.button1Url,
    },
    {
      label: renderTemplate(settings.button2Label, vars),
      url: settings.button2Url,
    },
  ]);
}

/**
 * Builds the Discord Rich Presence activity payload, or returns `null` if presence should be cleared.
 */
export function buildDiscordActivity(input: ActivityBuildInput): DiscordActivity | null {
  const { settings, vaultName, file, isIdle, timestampMs, idleStartMs } = input;
  const vars = buildTemplateVariables(file, vaultName, settings);

  const assets =
    settings.largeImageKey.trim() || settings.smallImageKey.trim()
      ? {
          large_image: settings.largeImageKey.trim() || undefined,
          large_text: settings.largeImageKey.trim()
            ? renderTemplate(settings.largeImageText, vars) || undefined
            : undefined,
          small_image: settings.smallImageKey.trim() || undefined,
          small_text: settings.smallImageKey.trim()
            ? renderTemplate(settings.smallImageText, vars) || undefined
            : undefined,
        }
      : undefined;

  const buttons = buildConfiguredButtons(settings, vars);

  const activeTimestamps = {
    start: Math.floor(timestampMs / 1000),
  };

  const blocked = isFileBlockedByPrivacy(
    file,
    settings.ignoredFolders,
    settings.ignoredTags
  );

  if (settings.privacyMode || blocked) {
    if (blocked && settings.privacyBehavior === "clear") {
      return null;
    }
    return {
      details: renderTemplate(settings.privacyDetails, vars) || "Editing notes",
      state: settings.showVaultName
        ? renderTemplate(settings.privacyState, vars) || undefined
        : undefined,
      timestamps: activeTimestamps,
      assets,
      buttons,
      instance: false,
    };
  }

  if (isIdle && settings.enableIdleDetection) {
    let idleTimestamps: DiscordActivity["timestamps"] = activeTimestamps;
    if (settings.idleTimerBehavior === "pause") {
      idleTimestamps = undefined;
    } else if (settings.idleTimerBehavior === "reset") {
      idleTimestamps = {
        start: Math.floor((idleStartMs ?? timestampMs) / 1000),
      };
    }

    return {
      details: renderTemplate(settings.idleDetails, vars) || "Idle in Obsidian",
      state: settings.showVaultName
        ? renderTemplate(settings.idleState, vars) || undefined
        : undefined,
      timestamps: idleTimestamps,
      assets,
      buttons,
      instance: false,
    };
  }

  const rawDetails = file?.frontmatterDetails
    ? renderTemplate(file.frontmatterDetails, vars)
    : settings.showFileName
      ? file
        ? renderTemplate(settings.detailsTemplate, vars)
        : renderTemplate(settings.noFileDetails, vars)
      : undefined;

  const rawState = file?.frontmatterState
    ? renderTemplate(file.frontmatterState, vars)
    : settings.showVaultName
      ? renderTemplate(settings.stateTemplate, vars)
      : undefined;

  return {
    details: rawDetails?.trim() || undefined,
    state: rawState?.trim() || undefined,
    timestamps: activeTimestamps,
    assets,
    buttons,
    instance: false,
  };
}
