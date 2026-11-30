import { App, PluginSettingTab, Setting } from "obsidian";
import type CordPresencePlugin from "../main";
import { formatElapsedTime } from "../status-bar";
import {
  ConnectionState,
  type CordPresenceSettings,
  DEFAULT_CLIENT_ID,
  type IdleTimerBehavior,
  type PrivacyBehavior,
} from "./types";

const TEMPLATE_TOKENS_HELP =
  "Tokens: {{file}}, {{filename}}, {{ext}}, {{vault}}, {{folder}}, {{words}}, {{chars}}, {{heading}}, {{mode}}.";

type StringSettingKey = Exclude<
  {
    [K in keyof CordPresenceSettings]: CordPresenceSettings[K] extends string ? K : never;
  }[keyof CordPresenceSettings],
  "privacyBehavior" | "idleTimerBehavior"
>;

type BooleanSettingKey = {
  [K in keyof CordPresenceSettings]: CordPresenceSettings[K] extends boolean ? K : never;
}[keyof CordPresenceSettings];

export class CordPresenceSettingsTab extends PluginSettingTab {
  private readonly plugin: CordPresencePlugin;
  private previewContainerEl: HTMLElement | null = null;

  constructor(app: App, plugin: CordPresencePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Live preview & diagnostics").setHeading();
    this.previewContainerEl = containerEl.createDiv({
      cls: "cord-presence-preview-section",
    });
    void this.renderPreview();

    new Setting(containerEl)
      .setName("Refresh preview")
      .setDesc(
        "Preview updates automatically as you edit settings. Click to re-read your active note."
      )
      .addButton((button) =>
        button.setButtonText("Refresh").onClick(() => {
          void this.renderPreview();
        })
      );

    new Setting(containerEl).setName("Discord connection").setHeading();

    new Setting(containerEl)
      .setName("Discord Application Client ID")
      .setDesc(
        "Uses the built-in CordPresence Discord Application ID by default. You can replace it with your own Application ID from the Discord Developer Portal."
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_CLIENT_ID)
          .setValue(this.plugin.settings.clientId)
          .onChange(async (value) => {
            await this.plugin.updateClientId(value);
            await this.renderPreview();
          })
      );

    new Setting(containerEl)
      .setName("Connection control")
      .setDesc("Connect or disconnect from the local Discord desktop client.")
      .addButton((button) => {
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
            this.display();
          });
      });

    this.addToggleSetting(
      containerEl,
      "Connect on startup",
      "Automatically connect to Discord when Obsidian launches.",
      "connectOnStart"
    );
    this.addToggleSetting(
      containerEl,
      "Auto-reconnect",
      "Retry connecting automatically if Discord is opened later or restarts.",
      "autoReconnect"
    );

    new Setting(containerEl)
      .setName("Reconnect interval (seconds)")
      .setDesc("Delay between automatic reconnect attempts (minimum 5 seconds).")
      .addText((text) =>
        text
          .setPlaceholder("15")
          .setValue(String(this.plugin.settings.reconnectIntervalSeconds))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 5) {
              this.plugin.settings.reconnectIntervalSeconds = parsed;
              await this.saveAndRefreshPreview();
            }
          })
      );

    new Setting(containerEl).setName("Rich Presence text & templates").setHeading();

    this.addToggleSetting(
      containerEl,
      "Show active file name",
      "Display the active note name in Discord Rich Presence.",
      "showFileName"
    );
    this.addToggleSetting(
      containerEl,
      "Show file extension",
      "Include the file extension in {{file}} (for example, Note.md).",
      "showFileExtension"
    );
    this.addToggleSetting(
      containerEl,
      "Show vault name",
      "Display the vault name line in Discord Rich Presence.",
      "showVaultName"
    );
    this.addTextSetting(
      containerEl,
      "Custom vault name",
      "Override {{vault}} with a custom name. Leave blank to use your actual vault name.",
      "My Vault",
      "customVaultName"
    );
    this.addTextSetting(
      containerEl,
      "Details template",
      `First line template. ${TEMPLATE_TOKENS_HELP} Note YAML overrides: cord-presence: false, cord-status, cord-state.`,
      "Editing {{file}}",
      "detailsTemplate"
    );
    this.addTextSetting(
      containerEl,
      "State template",
      `Second line template. ${TEMPLATE_TOKENS_HELP}`,
      "Vault: {{vault}}",
      "stateTemplate"
    );
    this.addTextSetting(
      containerEl,
      "No active file text",
      "Details text shown when no file is currently open.",
      "Browsing vault",
      "noFileDetails"
    );
    this.addToggleSetting(
      containerEl,
      "Use total session timer",
      "Count elapsed time from Obsidian startup instead of resetting when opening each note.",
      "useSessionTimer"
    );

    new Setting(containerEl).setName("Custom Discord buttons").setHeading();

    this.addTextSetting(
      containerEl,
      "Button 1 label",
      "Optional first clickable button label (max 32 characters; Discord may hide your own buttons on your local profile view).",
      "Digital Garden",
      "button1Label"
    );
    this.addTextSetting(
      containerEl,
      "Button 1 URL",
      "Destination URL for button 1 (must start with http:// or https://).",
      "https://example.com",
      "button1Url"
    );
    this.addTextSetting(
      containerEl,
      "Button 2 label",
      "Optional second clickable button label (max 32 characters).",
      "GitHub",
      "button2Label"
    );
    this.addTextSetting(
      containerEl,
      "Button 2 URL",
      "Destination URL for button 2 (must start with http:// or https://).",
      "https://github.com/username",
      "button2Url"
    );

    new Setting(containerEl).setName("Images & assets").setHeading();

    this.addTextSetting(
      containerEl,
      "Large image asset key",
      "Asset key uploaded under Rich Presence Art Assets in your Discord application.",
      "obsidian-logo",
      "largeImageKey"
    );
    this.addTextSetting(
      containerEl,
      "Large image hover text",
      "Tooltip shown when hovering over the large image.",
      "Obsidian",
      "largeImageText"
    );
    this.addTextSetting(
      containerEl,
      "Small image asset key",
      "Optional small corner icon asset key from your Discord application.",
      "Optional",
      "smallImageKey"
    );
    this.addTextSetting(
      containerEl,
      "Small image hover text",
      "Tooltip shown when hovering over the small image.",
      "Optional",
      "smallImageText"
    );

    new Setting(containerEl).setName("Privacy").setHeading();

    this.addToggleSetting(
      containerEl,
      "Privacy mode",
      "Hide all vault and file names across Discord Rich Presence.",
      "privacyMode"
    );
    this.addTextSetting(
      containerEl,
      "Privacy mode details text",
      "Details line shown when Privacy Mode is on or a note is blocked with generic text.",
      "Editing notes",
      "privacyDetails"
    );
    this.addTextSetting(
      containerEl,
      "Privacy mode state text",
      "State line shown when Privacy Mode is on (requires Show vault name enabled).",
      "Working in a private vault",
      "privacyState"
    );

    new Setting(containerEl)
      .setName("Ignored folders")
      .setDesc("Comma- or newline-separated folder paths to hide (for example: Private, Journal/Daily).")
      .addTextArea((text) =>
        text
          .setPlaceholder("Private\nJournal/Daily")
          .setValue(this.plugin.settings.ignoredFolders)
          .onChange(async (value) => {
            this.plugin.settings.ignoredFolders = value;
            await this.saveAndRefreshPreview();
          })
      );

    new Setting(containerEl)
      .setName("Ignored tags")
      .setDesc("Comma- or newline-separated tags to hide (for example: #private, #confidential).")
      .addTextArea((text) =>
        text
          .setPlaceholder("#private, #confidential")
          .setValue(this.plugin.settings.ignoredTags)
          .onChange(async (value) => {
            this.plugin.settings.ignoredTags = value;
            await this.saveAndRefreshPreview();
          })
      );

    new Setting(containerEl)
      .setName("Blocked note behavior")
      .setDesc("Choose whether notes blocked by folders, tags, or frontmatter show generic text or clear Rich Presence completely.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("generic", "Show generic privacy text")
          .addOption("clear", "Clear Rich Presence")
          .setValue(this.plugin.settings.privacyBehavior)
          .onChange(async (value) => {
            this.plugin.settings.privacyBehavior = value as PrivacyBehavior;
            await this.saveAndRefreshPreview();
          })
      );

    new Setting(containerEl).setName("Idle detection").setHeading();

    this.addToggleSetting(
      containerEl,
      "Enable idle detection",
      "Switch status to idle when there is no typing or navigation activity.",
      "enableIdleDetection"
    );

    new Setting(containerEl)
      .setName("Idle timeout (minutes)")
      .setDesc("Minutes of inactivity before switching to idle status.")
      .addText((text) =>
        text
          .setPlaceholder("5")
          .setValue(String(this.plugin.settings.idleTimeoutMinutes))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 1) {
              this.plugin.settings.idleTimeoutMinutes = parsed;
              await this.saveAndRefreshPreview();
            }
          })
      );

    this.addTextSetting(
      containerEl,
      "Idle details text",
      "Details line shown while idle.",
      "Idle in Obsidian",
      "idleDetails"
    );
    this.addTextSetting(
      containerEl,
      "Idle state text",
      `State line shown while idle. ${TEMPLATE_TOKENS_HELP}`,
      "Vault: {{vault}}",
      "idleState"
    );

    new Setting(containerEl)
      .setName("Idle timer behavior")
      .setDesc("Choose what happens to the elapsed timer while idle.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("reset", "Reset timer when idle begins")
          .addOption("pause", "Hide timer while idle")
          .addOption("keep", "Keep current note/session timer")
          .setValue(this.plugin.settings.idleTimerBehavior)
          .onChange(async (value) => {
            this.plugin.settings.idleTimerBehavior = value as IdleTimerBehavior;
            await this.saveAndRefreshPreview();
          })
      );

    new Setting(containerEl).setName("Status bar & notices").setHeading();

    this.addToggleSetting(
      containerEl,
      "Show status bar item",
      "Display Discord connection status in the bottom status bar.",
      "showStatusBar"
    );
    this.addToggleSetting(
      containerEl,
      "Auto-hide status bar label",
      "Collapse the status bar text to a dot shortly after connecting.",
      "autoHideStatusBar"
    );
    this.addToggleSetting(
      containerEl,
      "Show timer in status bar",
      "Display elapsed session or note time next to the status bar label.",
      "showConnectionTimer"
    );
    this.addToggleSetting(
      containerEl,
      "Show notices",
      "Show Obsidian popup notices when connecting, disconnecting, or toggling privacy mode.",
      "showNotices"
    );
  }

  private addTextSetting(
    containerEl: HTMLElement,
    name: string,
    desc: string,
    placeholder: string,
    key: StringSettingKey
  ): void {
    new Setting(containerEl)
      .setName(name)
      .setDesc(desc)
      .addText((text) =>
        text
          .setPlaceholder(placeholder)
          .setValue(this.plugin.settings[key])
          .onChange(async (value) => {
            this.plugin.settings[key] = value;
            await this.saveAndRefreshPreview();
          })
      );
  }

  private addToggleSetting(
    containerEl: HTMLElement,
    name: string,
    desc: string,
    key: BooleanSettingKey
  ): void {
    new Setting(containerEl)
      .setName(name)
      .setDesc(desc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings[key]).onChange(async (value) => {
          this.plugin.settings[key] = value;
          await this.saveAndRefreshPreview();
        })
      );
  }

  private async saveAndRefreshPreview(): Promise<void> {
    await this.plugin.saveSettings();
    await this.renderPreview();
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
