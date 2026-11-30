import {
  App,
  PluginSettingTab,
  type Setting,
  type SettingDefinitionItem,
} from "obsidian";
import type CordPresencePlugin from "../main";
import { formatElapsedTime } from "../status-bar";
import {
  ConnectionState,
  type CordPresenceSettings,
  DEFAULT_CLIENT_ID,
  DEFAULT_SETTINGS,
  type IdleTimerBehavior,
  type PrivacyBehavior,
} from "./types";

const TEMPLATE_TOKENS_HELP =
  "Tokens: {{file}}, {{filename}}, {{ext}}, {{vault}}, {{folder}}, {{words}}, {{chars}}, {{heading}}, {{mode}}.";

export class CordPresenceSettingsTab extends PluginSettingTab {
  private readonly plugin: CordPresencePlugin;
  private previewContainerEl: HTMLElement | null = null;

  constructor(app: App, plugin: CordPresencePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getControlValue(key: string): unknown {
    if (key in this.plugin.settings) {
      return this.plugin.settings[key as keyof CordPresenceSettings];
    }
    return undefined;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (!(key in this.plugin.settings)) {
      return;
    }

    const typedKey = key as keyof CordPresenceSettings;
    if (typedKey === "clientId") {
      await this.plugin.updateClientId(typeof value === "string" ? value : "");
      await this.renderPreview();
      return;
    }

    (this.plugin.settings as unknown as Record<string, unknown>)[typedKey] = value;
    await this.plugin.saveSettings();
    await this.renderPreview();
  }

  getSettingDefinitions(): SettingDefinitionItem<keyof CordPresenceSettings>[] {
    return [
      {
        type: "group",
        heading: "Live preview & diagnostics",
        items: [
          {
            name: "Live preview",
            searchable: false,
            render: (setting: Setting) => {
              setting.settingEl.empty();
              setting.settingEl.addClass("cord-presence-preview-row");
              this.previewContainerEl = setting.settingEl.createDiv({
                cls: "cord-presence-preview-section",
              });
              void this.renderPreview();
              return () => {
                if (this.previewContainerEl && !this.previewContainerEl.isConnected) {
                  this.previewContainerEl = null;
                }
              };
            },
          },
          {
            name: "Refresh preview",
            desc: "Preview updates automatically as you edit settings. Click to re-read your active note.",
            searchable: false,
            render: (setting: Setting) => {
              setting.addButton((button) =>
                button.setButtonText("Refresh").onClick(() => {
                  void this.renderPreview();
                })
              );
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Discord connection",
        items: [
          {
            name: "Discord Application Client ID",
            desc: "Uses the built-in CordPresence Discord Application ID by default. You can replace it with your own Application ID from the Discord Developer Portal.",
            control: {
              key: "clientId",
              type: "text",
              defaultValue: DEFAULT_CLIENT_ID,
              placeholder: DEFAULT_CLIENT_ID,
            },
          },
          {
            name: "Connection control",
            desc: "Connect or disconnect from the local Discord desktop client.",
            searchable: false,
            render: (setting: Setting) => {
              setting.addButton((button) => {
                const connected =
                  this.plugin.getConnectionState() !== ConnectionState.Disconnected;
                button
                  .setButtonText(connected ? "Disconnect" : "Connect now")
                  .setCta()
                  .onClick(async () => {
                    if (
                      this.plugin.getConnectionState() === ConnectionState.Disconnected
                    ) {
                      await this.plugin.connect({ manual: true });
                    } else {
                      await this.plugin.disconnect(true);
                    }
                    this.update();
                  });
              });
            },
          },
          {
            name: "Connect on startup",
            desc: "Automatically connect to Discord when Obsidian launches.",
            control: {
              key: "connectOnStart",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.connectOnStart,
            },
          },
          {
            name: "Auto-reconnect",
            desc: "Retry connecting automatically if Discord is opened later or restarts.",
            control: {
              key: "autoReconnect",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.autoReconnect,
            },
          },
          {
            name: "Reconnect interval (seconds)",
            desc: "Delay between automatic reconnect attempts (minimum 5 seconds).",
            control: {
              key: "reconnectIntervalSeconds",
              type: "number",
              defaultValue: DEFAULT_SETTINGS.reconnectIntervalSeconds,
              placeholder: "15",
              min: 5,
              validate: (value: number) =>
                Number.isFinite(value) && value >= 5
                  ? undefined
                  : "Enter at least 5 seconds.",
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Rich Presence text & templates",
        items: [
          {
            name: "Show active file name",
            desc: "Display the active note name in Discord Rich Presence.",
            control: {
              key: "showFileName",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.showFileName,
            },
          },
          {
            name: "Show file extension",
            desc: "Include the file extension in {{file}} (for example, Note.md).",
            control: {
              key: "showFileExtension",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.showFileExtension,
            },
          },
          {
            name: "Show vault name",
            desc: "Display the vault name line in Discord Rich Presence.",
            control: {
              key: "showVaultName",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.showVaultName,
            },
          },
          {
            name: "Custom vault name",
            desc: "Override {{vault}} with a custom name. Leave blank to use your actual vault name.",
            control: {
              key: "customVaultName",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.customVaultName,
              placeholder: "My Vault",
            },
          },
          {
            name: "Details template",
            desc: `First line template. ${TEMPLATE_TOKENS_HELP} Note YAML overrides: cord-presence: false, cord-status, cord-state.`,
            control: {
              key: "detailsTemplate",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.detailsTemplate,
              placeholder: "Editing {{file}}",
            },
          },
          {
            name: "State template",
            desc: `Second line template. ${TEMPLATE_TOKENS_HELP}`,
            control: {
              key: "stateTemplate",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.stateTemplate,
              placeholder: "Vault: {{vault}}",
            },
          },
          {
            name: "No active file text",
            desc: "Details text shown when no file is currently open.",
            control: {
              key: "noFileDetails",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.noFileDetails,
              placeholder: "Browsing vault",
            },
          },
          {
            name: "Use total session timer",
            desc: "Count elapsed time from Obsidian startup instead of resetting when opening each note.",
            control: {
              key: "useSessionTimer",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.useSessionTimer,
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Custom Discord buttons",
        items: [
          {
            name: "Button 1 label",
            desc: "Optional first clickable button label (max 32 characters; Discord may hide your own buttons on your local profile view).",
            control: {
              key: "button1Label",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.button1Label,
              placeholder: "Digital Garden",
            },
          },
          {
            name: "Button 1 URL",
            desc: "Destination URL for button 1 (must start with http:// or https://).",
            control: {
              key: "button1Url",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.button1Url,
              placeholder: "https://example.com",
            },
          },
          {
            name: "Button 2 label",
            desc: "Optional second clickable button label (max 32 characters).",
            control: {
              key: "button2Label",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.button2Label,
              placeholder: "GitHub",
            },
          },
          {
            name: "Button 2 URL",
            desc: "Destination URL for button 2 (must start with http:// or https://).",
            control: {
              key: "button2Url",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.button2Url,
              placeholder: "https://github.com/username",
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Images & assets",
        items: [
          {
            name: "Large image asset key",
            desc: "Asset key uploaded under Rich Presence Art Assets in your Discord application.",
            control: {
              key: "largeImageKey",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.largeImageKey,
              placeholder: "obsidian-logo",
            },
          },
          {
            name: "Large image hover text",
            desc: "Tooltip shown when hovering over the large image.",
            control: {
              key: "largeImageText",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.largeImageText,
              placeholder: "Obsidian",
            },
          },
          {
            name: "Small image asset key",
            desc: "Optional small corner icon asset key from your Discord application.",
            control: {
              key: "smallImageKey",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.smallImageKey,
              placeholder: "Optional",
            },
          },
          {
            name: "Small image hover text",
            desc: "Tooltip shown when hovering over the small image.",
            control: {
              key: "smallImageText",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.smallImageText,
              placeholder: "Optional",
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Privacy",
        items: [
          {
            name: "Privacy mode",
            desc: "Hide all vault and file names across Discord Rich Presence.",
            control: {
              key: "privacyMode",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.privacyMode,
            },
          },
          {
            name: "Privacy mode details text",
            desc: "Details line shown when Privacy Mode is on or a note is blocked with generic text.",
            control: {
              key: "privacyDetails",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.privacyDetails,
              placeholder: "Editing notes",
            },
          },
          {
            name: "Privacy mode state text",
            desc: "State line shown when Privacy Mode is on (requires Show vault name enabled).",
            control: {
              key: "privacyState",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.privacyState,
              placeholder: "Working in a private vault",
            },
          },
          {
            name: "Ignored folders",
            desc: "Comma- or newline-separated folder paths to hide (for example: Private, Journal/Daily).",
            control: {
              key: "ignoredFolders",
              type: "textarea",
              defaultValue: DEFAULT_SETTINGS.ignoredFolders,
              placeholder: "Private\nJournal/Daily",
              rows: 3,
            },
          },
          {
            name: "Ignored tags",
            desc: "Comma- or newline-separated tags to hide (for example: #private, #confidential).",
            control: {
              key: "ignoredTags",
              type: "textarea",
              defaultValue: DEFAULT_SETTINGS.ignoredTags,
              placeholder: "#private, #confidential",
              rows: 3,
            },
          },
          {
            name: "Blocked note behavior",
            desc: "Choose whether notes blocked by folders, tags, or frontmatter show generic text or clear Rich Presence completely.",
            control: {
              key: "privacyBehavior",
              type: "dropdown",
              defaultValue: DEFAULT_SETTINGS.privacyBehavior,
              options: {
                generic: "Show generic privacy text",
                clear: "Clear Rich Presence",
              } satisfies Record<PrivacyBehavior, string>,
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Idle detection",
        items: [
          {
            name: "Enable idle detection",
            desc: "Switch status to idle when there is no typing or navigation activity.",
            control: {
              key: "enableIdleDetection",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.enableIdleDetection,
            },
          },
          {
            name: "Idle timeout (minutes)",
            desc: "Minutes of inactivity before switching to idle status.",
            control: {
              key: "idleTimeoutMinutes",
              type: "number",
              defaultValue: DEFAULT_SETTINGS.idleTimeoutMinutes,
              placeholder: "5",
              min: 1,
              validate: (value: number) =>
                Number.isFinite(value) && value >= 1
                  ? undefined
                  : "Enter at least 1 minute.",
            },
          },
          {
            name: "Idle details text",
            desc: "Details line shown while idle.",
            control: {
              key: "idleDetails",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.idleDetails,
              placeholder: "Idle in Obsidian",
            },
          },
          {
            name: "Idle state text",
            desc: `State line shown while idle. ${TEMPLATE_TOKENS_HELP}`,
            control: {
              key: "idleState",
              type: "text",
              defaultValue: DEFAULT_SETTINGS.idleState,
              placeholder: "Vault: {{vault}}",
            },
          },
          {
            name: "Idle timer behavior",
            desc: "Choose what happens to the elapsed timer while idle.",
            control: {
              key: "idleTimerBehavior",
              type: "dropdown",
              defaultValue: DEFAULT_SETTINGS.idleTimerBehavior,
              options: {
                reset: "Reset timer when idle begins",
                pause: "Hide timer while idle",
                keep: "Keep current note/session timer",
              } satisfies Record<IdleTimerBehavior, string>,
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Status bar & notices",
        items: [
          {
            name: "Show status bar item",
            desc: "Display Discord connection status in the bottom status bar.",
            control: {
              key: "showStatusBar",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.showStatusBar,
            },
          },
          {
            name: "Auto-hide status bar label",
            desc: "Collapse the status bar text to a dot shortly after connecting.",
            control: {
              key: "autoHideStatusBar",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.autoHideStatusBar,
            },
          },
          {
            name: "Show timer in status bar",
            desc: "Display elapsed session or note time next to the status bar label.",
            control: {
              key: "showConnectionTimer",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.showConnectionTimer,
            },
          },
          {
            name: "Show notices",
            desc: "Show Obsidian popup notices when connecting, disconnecting, or toggling privacy mode.",
            control: {
              key: "showNotices",
              type: "toggle",
              defaultValue: DEFAULT_SETTINGS.showNotices,
            },
          },
        ],
      },
    ];
  }

  private async renderPreview(): Promise<void> {
    const container = this.previewContainerEl;
    if (!container) {
      return;
    }

    const [activity, diag] = await Promise.all([
      this.plugin.getPreviewActivity(),
      Promise.resolve(this.plugin.getDiagnostics()),
    ]);

    container.empty();

    const card = container.createDiv({ cls: "cord-presence-preview-card" });
    card.createDiv({
      cls: "cord-presence-preview-header",
      text: "Playing Obsidian (Preview)",
    });

    if (!activity) {
      card.createDiv({
        cls: "cord-presence-preview-empty",
        text: "Rich Presence is cleared for the active note.",
      });
    } else {
      const body = card.createDiv({ cls: "cord-presence-preview-body" });
      if (activity.assets?.large_image) {
        const badge = body.createDiv({
          cls: "cord-presence-preview-asset",
          text: activity.assets.large_image.slice(0, 2).toUpperCase(),
        });
        badge.setAttr(
          "title",
          activity.assets.large_text ?? activity.assets.large_image
        );
      }

      const lines = body.createDiv({ cls: "cord-presence-preview-lines" });
      if (activity.details) {
        lines.createDiv({
          cls: "cord-presence-preview-details",
          text: activity.details,
        });
      }
      if (activity.state) {
        lines.createDiv({
          cls: "cord-presence-preview-state",
          text: activity.state,
        });
      }
      if (activity.timestamps?.start) {
        const elapsedMs = Math.max(0, Date.now() - activity.timestamps.start * 1000);
        lines.createDiv({
          cls: "cord-presence-preview-timer",
          text: `${formatElapsedTime(elapsedMs)} elapsed`,
        });
      }

      if (activity.buttons && activity.buttons.length > 0) {
        const btnRow = card.createDiv({ cls: "cord-presence-preview-buttons" });
        for (const btn of activity.buttons) {
          const btnEl = btnRow.createDiv({
            cls: "cord-presence-preview-button",
            text: btn.label,
          });
          btnEl.setAttr("title", btn.url);
        }
      }
    }

    const diagEl = container.createDiv({ cls: "cord-presence-diagnostics" });
    diagEl.createDiv({
      text: `State: ${diag.connectionState}`,
    });
    diagEl.createDiv({
      text: `IPC socket: ${diag.activeSocketPath ?? "None"}`,
    });
    diagEl.createDiv({
      text: `Last error: ${diag.lastError ?? "None"}`,
    });
  }
}
