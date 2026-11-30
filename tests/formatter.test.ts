import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDiscordActivity,
  buildTemplateVariables,
  countWordsAndChars,
  extractFrontmatterOverrides,
  isFileBlockedByPrivacy,
  parseListSetting,
  renderTemplate,
} from "../src/presence/formatter.ts";
import { DEFAULT_SETTINGS } from "../src/settings/types.ts";

test("countWordsAndChars handles empty and multi-line text", () => {
  assert.deepEqual(countWordsAndChars(""), { words: 0, chars: 0 });
  assert.deepEqual(countWordsAndChars("   \n\t "), { words: 0, chars: 6 });
  assert.deepEqual(countWordsAndChars("Hello world\nfrom Obsidian"), {
    words: 4,
    chars: 25,
  });
});

test("parseListSetting handles commas, newlines, and whitespace", () => {
  assert.deepEqual(parseListSetting("Private, Journal/Daily\n  #secret  "), [
    "Private",
    "Journal/Daily",
    "#secret",
  ]);
});

test("extractFrontmatterOverrides reads cord-presence, cord-status, and cord-state", () => {
  assert.deepEqual(extractFrontmatterOverrides(undefined), { hidden: false });
  assert.deepEqual(
    extractFrontmatterOverrides({
      "cord-presence": false,
      "cord-status": "Drafting Chapter 3",
      "cord-state": "Novel",
    }),
    {
      hidden: true,
      details: "Drafting Chapter 3",
      state: "Novel",
    }
  );
  assert.deepEqual(
    extractFrontmatterOverrides({
      "cord-presence": "off",
    }),
    {
      hidden: true,
      details: undefined,
      state: undefined,
    }
  );
});

test("isFileBlockedByPrivacy matches nested folders, tags, and frontmatter", () => {
  const file = {
    path: "Journal/2026/Nov.md",
    basename: "Nov",
    extension: "md",
    tags: ["#Daily", "#Private"],
  };

  assert.equal(isFileBlockedByPrivacy(file, "Journal", ""), true);
  assert.equal(isFileBlockedByPrivacy(file, "Journal/2026/", ""), true);
  assert.equal(isFileBlockedByPrivacy(file, "Work", ""), false);
  assert.equal(isFileBlockedByPrivacy(file, "", "private"), true);
  assert.equal(isFileBlockedByPrivacy(file, "", "#PUBLIC"), false);
  assert.equal(
    isFileBlockedByPrivacy({ ...file, frontmatterHidden: true }, "", ""),
    true
  );
});

test("buildTemplateVariables and renderTemplate support richer tokens", () => {
  const vars = buildTemplateVariables(
    {
      path: "Projects/CordPresence/Plan.md",
      basename: "Plan",
      extension: "md",
      tags: [],
      words: 420,
      chars: 2800,
      heading: "Architecture",
      mode: "Editing",
    },
    "MyVault",
    { customVaultName: "", showFileExtension: true }
  );

  assert.equal(vars.file, "Plan.md");
  assert.equal(vars.filename, "Plan");
  assert.equal(vars.ext, "md");
  assert.equal(vars.vault, "MyVault");
  assert.equal(vars.folder, "Projects/CordPresence");
  assert.equal(vars.words, "420");
  assert.equal(vars.chars, "2800");
  assert.equal(vars.heading, "Architecture");
  assert.equal(vars.mode, "Editing");

  assert.equal(
    renderTemplate("{{mode}} {{file}} - {{heading}} ({{words}}w / {{chars}}c)", vars),
    "Editing Plan.md - Architecture (420w / 2800c)"
  );
});

test("buildDiscordActivity respects frontmatter overrides, idle timer modes, buttons, and privacy", () => {
  const baseFile = {
    path: "Notes/Ideas.md",
    basename: "Ideas",
    extension: "md",
    tags: [],
    words: 150,
    chars: 900,
    heading: "Intro",
    mode: "Editing",
  };

  const normalActivity = buildDiscordActivity({
    settings: {
      ...DEFAULT_SETTINGS,
      button1Label: "Garden",
      button1Url: "https://garden.example.com",
    },
    vaultName: "MainVault",
    file: baseFile,
    isIdle: false,
    timestampMs: 1_700_000_000_000,
  });
  assert.ok(normalActivity);
  assert.equal(normalActivity.details, "Editing Ideas");
  assert.equal(normalActivity.state, "Vault: MainVault");
  assert.deepEqual(normalActivity.timestamps, { start: 1_700_000_000 });
  assert.deepEqual(normalActivity.buttons, [
    { label: "Garden", url: "https://garden.example.com/" },
  ]);

  const frontmatterOverride = buildDiscordActivity({
    settings: { ...DEFAULT_SETTINGS },
    vaultName: "MainVault",
    file: {
      ...baseFile,
      frontmatterDetails: "Drafting {{words}} words",
      frontmatterState: "Section: {{heading}}",
    },
    isIdle: false,
    timestampMs: 1_700_000_000_000,
  });
  assert.ok(frontmatterOverride);
  assert.equal(frontmatterOverride.details, "Drafting 150 words");
  assert.equal(frontmatterOverride.state, "Section: Intro");

  const frontmatterCleared = buildDiscordActivity({
    settings: { ...DEFAULT_SETTINGS, privacyBehavior: "clear" },
    vaultName: "MainVault",
    file: { ...baseFile, frontmatterHidden: true },
    isIdle: false,
    timestampMs: 1_700_000_000_000,
  });
  assert.equal(frontmatterCleared, null);

  const idlePaused = buildDiscordActivity({
    settings: { ...DEFAULT_SETTINGS, idleTimerBehavior: "pause" },
    vaultName: "MainVault",
    file: baseFile,
    isIdle: true,
    timestampMs: 1_700_000_000_000,
    idleStartMs: 1_700_000_300_000,
  });
  assert.ok(idlePaused);
  assert.equal(idlePaused.details, "Idle in Obsidian");
  assert.equal(idlePaused.timestamps, undefined);

  const idleReset = buildDiscordActivity({
    settings: { ...DEFAULT_SETTINGS, idleTimerBehavior: "reset" },
    vaultName: "MainVault",
    file: baseFile,
    isIdle: true,
    timestampMs: 1_700_000_000_000,
    idleStartMs: 1_700_000_300_000,
  });
  assert.ok(idleReset);
  assert.deepEqual(idleReset.timestamps, { start: 1_700_000_300 });
});
