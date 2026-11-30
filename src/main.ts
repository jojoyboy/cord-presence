import {
  MarkdownView,
  Notice,
  Platform,
  Plugin,
  TFile,
  getAllTags,
} from "obsidian";
import {
  type DiscordActivity,
  DiscordIpcClient,
} from "./discord/ipc-client";
import {
  buildDiscordActivity,
  countWordsAndChars,
  extractFrontmatterOverrides,
  type FileContext,
} from "./presence/formatter";
import { CordPresenceSettingsTab } from "./settings/settings-tab";
import {
  ConnectionState,
  type CordPresenceSettings,
  DEFAULT_SETTINGS,
} from "./settings/types";
import { StatusBar } from "./status-bar";

const IDLE_CHECK_INTERVAL_MS = 10_000;
const STATUS_TIMER_INTERVAL_MS = 1_000;
const ACTIVITY_THROTTLE_MS = 2_000;
const PRESENCE_DEBOUNCE_MS = 1_200;
const CLIENT_ID_RECONNECT_DEBOUNCE_MS = 900;

export interface PluginDiagnostics {
  connectionState: ConnectionState;
  activeSocketPath: string | null;
  lastError: string | null;
  connectedClientId: string | null;
}

export default class CordPresencePlugin extends Plugin {
  public settings: CordPresenceSettings = { ...DEFAULT_SETTINGS };
  private statusBar: StatusBar | null = null;
  private rpcClient: DiscordIpcClient | null = null;
  private connectionState: ConnectionState = ConnectionState.Disconnected;
  private connectedClientId: string | null = null;
  private lastError: string | null = null;
  private currentFile: TFile | null = null;
  private cachedStats = new Map<string, { mtime: number; words: number; chars: number }>();
  private sessionStartMs = Date.now();
  private fileStartMs = Date.now();
  private idleStartMs = Date.now();
  private lastActivityMs = Date.now();
  private isIdle = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private clientIdDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSentActivityJson: string | null = null;
  private manualDisconnect = false;

  async onload(): Promise<void> {
    await this.loadSettings();

    if (!Platform.isDesktopApp) {
      return;
    }

    this.sessionStartMs = Date.now();
    this.fileStartMs = Date.now();
    this.lastActivityMs = Date.now();

    const statusBarEl = this.addStatusBarItem();
    this.statusBar = new StatusBar(statusBarEl);
    this.registerDomEvent(statusBarEl, "click", () => {
      void this.handleStatusBarActivate();
    });
    this.registerDomEvent(statusBarEl, "keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void this.handleStatusBarActivate();
      }
    });

    this.addSettingTab(new CordPresenceSettingsTab(this.app, this));

    this.addCommand({
      id: "reconnect-discord",
      name: "Reconnect to Discord",
      callback: () => {
        void this.connect({ manual: true });
      },
    });

    this.addCommand({
      id: "disconnect-discord",
      name: "Disconnect from Discord",
      callback: () => {
        void this.disconnect(true);
      },
    });

    this.addCommand({
      id: "toggle-privacy-mode",
      name: "Toggle privacy mode",
      callback: () => {
        void this.togglePrivacyMode();
      },
    });

    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        void this.handleFileOpen(file);
      })
    );

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.markUserActive();
        this.schedulePresenceRefresh();
      })
    );

    this.registerEvent(
      this.app.workspace.on("editor-change", () => {
        this.markUserActive();
        this.schedulePresenceRefresh();
      })
    );

    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (this.currentFile && file.path === this.currentFile.path) {
          this.schedulePresenceRefresh();
        }
      })
    );

    this.registerDomEvent(window, "keydown", () => {
      this.markUserActive();
    });

    this.registerDomEvent(window, "pointerdown", () => {
      this.markUserActive();
    });

    this.registerInterval(
      window.setInterval(() => {
        this.checkIdleState();
      }, IDLE_CHECK_INTERVAL_MS)
    );

    this.registerInterval(
      window.setInterval(() => {
        this.statusBar?.refreshTimer(
          this.getStatusBarSinceMs(),
          this.settings.showConnectionTimer,
          this.isIdle,
          this.settings.idleTimerBehavior
        );
      }, STATUS_TIMER_INTERVAL_MS)
    );

    this.currentFile = this.app.workspace.getActiveFile();
    this.syncStatusBar();

    if (this.settings.connectOnStart && this.settings.clientId.trim()) {
      this.app.workspace.onLayoutReady(() => {
        this.currentFile = this.app.workspace.getActiveFile();
        void this.connect({ manual: false });
      });
    }
  }

  onunload(): void {
    this.clearAllTimers();
    if (this.rpcClient) {
      const client = this.rpcClient;
      this.rpcClient = null;
      void client.clearActivity().catch(() => undefined).finally(() => {
        client.destroy();
      });
    }
    this.statusBar?.destroy();
    this.statusBar = null;
  }

  public getConnectionState(): ConnectionState {
    return this.connectionState;
  }

  public getDiagnostics(): PluginDiagnostics {
    const ipcDiag = this.rpcClient?.getDiagnostics();
    return {
      connectionState: this.connectionState,
      activeSocketPath: ipcDiag?.activeSocketPath ?? null,
      lastError: ipcDiag?.lastError ?? this.lastError,
      connectedClientId: this.connectedClientId,
    };
  }

  public async getPreviewActivity(): Promise<DiscordActivity | null> {
    const activeFile = this.app.workspace.getActiveFile();
    const fileContext = await this.buildFileContext(activeFile);
    return buildDiscordActivity({
      settings: this.settings,
      vaultName: this.app.vault.getName(),
      file: fileContext,
      isIdle: this.isIdle,
      timestampMs: this.getActiveTimestampMs(),
      idleStartMs: this.idleStartMs,
    });
  }

  public async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<CordPresenceSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(loaded ?? {}) };
  }

  public async saveSettings(options: { immediatePresence?: boolean } = {}): Promise<void> {
    await this.saveData(this.settings);
    this.syncStatusBar();
    if (options.immediatePresence) {
      await this.refreshPresence();
    } else {
      this.schedulePresenceRefresh(400);
    }
  }

  /**
   * Persists a changed Client ID and automatically reconnects when connected or auto-connect is enabled.
   */
  public async updateClientId(rawClientId: string): Promise<void> {
    const nextId = rawClientId.trim();
    const changed = nextId !== this.settings.clientId;
    this.settings.clientId = nextId;
    await this.saveData(this.settings);
    this.syncStatusBar();

    if (!changed) {
      return;
    }

    if (this.clientIdDebounceTimer !== null) {
      clearTimeout(this.clientIdDebounceTimer);
      this.clientIdDebounceTimer = null;
    }

    if (!nextId) {
      if (this.connectionState !== ConnectionState.Disconnected) {
        await this.disconnect(false);
      }
      return;
    }

    if (
      this.connectedClientId !== nextId &&
      (this.connectionState !== ConnectionState.Disconnected || this.settings.connectOnStart)
    ) {
      this.clientIdDebounceTimer = setTimeout(() => {
        this.clientIdDebounceTimer = null;
        void this.connect({ manual: false });
      }, CLIENT_ID_RECONNECT_DEBOUNCE_MS);
    }
  }

  public async connect(options: { manual: boolean }): Promise<void> {
    this.clearReconnectTimer();
    if (options.manual) {
      this.manualDisconnect = false;
    }

    const clientId = this.settings.clientId.trim();
    if (!clientId) {
      this.connectionState = ConnectionState.Disconnected;
      this.connectedClientId = null;
      this.syncStatusBar();
      if (options.manual) {
        this.notify("Set a Discord Application Client ID in CordPresence settings first.");
      }
      return;
    }

    if (this.connectionState === ConnectionState.Connecting) {
      return;
    }

    this.destroyRpcClient();
    this.lastSentActivityJson = null;
    this.connectionState = ConnectionState.Connecting;
    this.syncStatusBar();

    const client = new DiscordIpcClient({
      onClose: () => {
        if (this.rpcClient !== client) {
          return;
        }
        this.rpcClient = null;
        this.connectedClientId = null;
        this.lastSentActivityJson = null;
        this.connectionState = ConnectionState.Disconnected;
        this.syncStatusBar();
        if (!this.manualDisconnect && this.settings.autoReconnect) {
          this.scheduleReconnect();
        }
      },
      onError: (err) => {
        this.lastError = err.message;
        console.error("cord-presence:", err);
      },
    });

    this.rpcClient = client;

    try {
      await client.connect(clientId);
      if (this.rpcClient !== client) {
        client.destroy();
        return;
      }

      this.connectionState = ConnectionState.Connected;
      this.connectedClientId = clientId;
      this.lastError = null;
      this.sessionStartMs = Date.now();
      this.fileStartMs = Date.now();
      this.currentFile = this.app.workspace.getActiveFile();
      this.syncStatusBar();
      await this.refreshPresence();

      if (options.manual || this.settings.showNotices) {
        this.notify("Connected to Discord.");
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.lastError = errorMessage;
      if (this.rpcClient === client) {
        this.rpcClient = null;
      }
      this.connectedClientId = null;
      client.destroy();
      this.connectionState = ConnectionState.Disconnected;
      this.syncStatusBar();

      console.warn("cord-presence: failed to connect to Discord", err);
      if (options.manual) {
        this.notify("Could not connect to Discord. Make sure the Discord desktop app is running.");
      }

      if (!this.manualDisconnect && this.settings.autoReconnect) {
        this.scheduleReconnect();
      }
    }
  }

  public async disconnect(manual: boolean): Promise<void> {
    this.manualDisconnect = manual;
    this.clearReconnectTimer();
    this.clearPresenceDebounceTimer();

    const client = this.rpcClient;
    this.rpcClient = null;
    this.connectedClientId = null;
    this.lastSentActivityJson = null;
    this.connectionState = ConnectionState.Disconnected;
    this.syncStatusBar();

    if (client) {
      try {
        await client.clearActivity();
      } catch {
        // Ignore clear errors during disconnect.
      }
      client.destroy();
    }

    if (manual) {
      this.notify("Disconnected from Discord.");
    }
  }

  public schedulePresenceRefresh(delayMs: number = PRESENCE_DEBOUNCE_MS): void {
    this.clearPresenceDebounceTimer();
    this.presenceDebounceTimer = setTimeout(() => {
      this.presenceDebounceTimer = null;
      void this.refreshPresence();
    }, delayMs);
  }

  public async refreshPresence(): Promise<void> {
    if (this.connectionState !== ConnectionState.Connected || !this.rpcClient) {
      return;
    }

    const fileContext = await this.buildFileContext(this.currentFile);
    const activity = buildDiscordActivity({
      settings: this.settings,
      vaultName: this.app.vault.getName(),
      file: fileContext,
      isIdle: this.isIdle,
      timestampMs: this.getActiveTimestampMs(),
      idleStartMs: this.idleStartMs,
    });

    const serialized = JSON.stringify(activity);
    if (serialized === this.lastSentActivityJson) {
      return;
    }

    try {
      await this.rpcClient.setActivity(activity);
      this.lastSentActivityJson = serialized;
      this.lastError = null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      console.warn("cord-presence: failed to update activity", err);
    }
  }

  private async handleStatusBarActivate(): Promise<void> {
    if (!this.settings.clientId.trim()) {
      this.notify("Open Settings -> CordPresence to enter your Discord Application Client ID.");
      return;
    }
    if (this.connectionState === ConnectionState.Disconnected) {
      await this.connect({ manual: true });
    } else {
      await this.disconnect(true);
    }
  }

  private async togglePrivacyMode(): Promise<void> {
    this.settings.privacyMode = !this.settings.privacyMode;
    await this.saveSettings({ immediatePresence: true });
    this.notify(
      this.settings.privacyMode ? "Privacy mode enabled." : "Privacy mode disabled."
    );
  }

  private async handleFileOpen(file: TFile | null): Promise<void> {
    this.currentFile = file;
    this.fileStartMs = Date.now();
    this.lastActivityMs = Date.now();
    if (this.isIdle) {
      this.isIdle = false;
      this.syncStatusBar();
    }
    this.schedulePresenceRefresh(400);
  }

  private markUserActive(): void {
    const now = Date.now();
    if (now - this.lastActivityMs < ACTIVITY_THROTTLE_MS && !this.isIdle) {
      return;
    }
    this.lastActivityMs = now;
    if (this.isIdle) {
      this.isIdle = false;
      this.syncStatusBar();
      this.schedulePresenceRefresh(250);
    }
  }

  private checkIdleState(): void {
    if (!this.settings.enableIdleDetection || this.connectionState !== ConnectionState.Connected) {
      return;
    }
    const timeoutMs = Math.max(1, this.settings.idleTimeoutMinutes) * 60_000;
    const shouldBeIdle = Date.now() - this.lastActivityMs >= timeoutMs;
    if (shouldBeIdle !== this.isIdle) {
      this.isIdle = shouldBeIdle;
      if (shouldBeIdle) {
        this.idleStartMs = Date.now();
      }
      this.syncStatusBar();
      void this.refreshPresence();
    }
  }

  private async buildFileContext(file: TFile | null): Promise<FileContext | null> {
    const activeView = this.app.workspace.getMostRecentLeaf()?.view;
    const mode = this.detectViewMode(activeView);

    if (!file) {
      return null;
    }

    const cache = this.app.metadataCache.getFileCache(file);
    const tags = cache ? getAllTags(cache) ?? [] : [];
    const overrides = extractFrontmatterOverrides(
      cache?.frontmatter as Record<string, unknown> | undefined
    );

    const activeMarkdownView =
      activeView instanceof MarkdownView && activeView.file?.path === file.path
        ? activeView
        : null;

    let heading = "";
    if (cache?.headings && cache.headings.length > 0) {
      if (activeMarkdownView) {
        const cursorLine = activeMarkdownView.editor.getCursor().line;
        for (const h of cache.headings) {
          if (h.position.start.line <= cursorLine) {
            heading = h.heading;
          } else {
            break;
          }
        }
      } else {
        heading = cache.headings[0].heading;
      }
    }

    let words = 0;
    let chars = 0;
    if (activeMarkdownView) {
      const stats = countWordsAndChars(activeMarkdownView.editor.getValue());
      words = stats.words;
      chars = stats.chars;
      this.cachedStats.set(file.path, { mtime: file.stat.mtime, words, chars });
    } else if (file.extension === "md") {
      const existing = this.cachedStats.get(file.path);
      if (existing && existing.mtime === file.stat.mtime) {
        words = existing.words;
        chars = existing.chars;
      } else {
        try {
          const content = await this.app.vault.cachedRead(file);
          const stats = countWordsAndChars(content);
          words = stats.words;
          chars = stats.chars;
          this.cachedStats.set(file.path, { mtime: file.stat.mtime, words, chars });
        } catch {
          // Ignore read failures on transient files.
        }
      }
    }

    return {
      path: file.path,
      basename: file.basename,
      extension: file.extension,
      tags,
      words,
      chars,
      heading,
      mode,
      frontmatterHidden: overrides.hidden,
      frontmatterDetails: overrides.details,
      frontmatterState: overrides.state,
    };
  }

  private detectViewMode(view: unknown): string {
    if (!view || typeof view !== "object") {
      return "Viewing";
    }
    if (view instanceof MarkdownView) {
      return view.getMode() === "preview" ? "Reading" : "Editing";
    }
    if ("getViewType" in view && typeof (view as { getViewType: () => string }).getViewType === "function") {
      const viewType = (view as { getViewType: () => string }).getViewType();
      switch (viewType) {
        case "canvas":
          return "Canvas";
        case "graph":
        case "localgraph":
          return "Graph";
        case "pdf":
          return "Reading PDF";
        case "image":
          return "Viewing image";
        default:
          return "Viewing";
      }
    }
    return "Viewing";
  }

  private getActiveTimestampMs(): number {
    return this.settings.useSessionTimer ? this.sessionStartMs : this.fileStartMs;
  }

  private getStatusBarSinceMs(): number {
    if (this.isIdle && this.settings.idleTimerBehavior === "reset") {
      return this.idleStartMs;
    }
    return this.getActiveTimestampMs();
  }

  private syncStatusBar(): void {
    this.statusBar?.update({
      visible: this.settings.showStatusBar,
      state: this.connectionState,
      isIdle: this.isIdle,
      idleTimerBehavior: this.settings.idleTimerBehavior,
      autoHide: this.settings.autoHideStatusBar,
      showTimer: this.settings.showConnectionTimer,
      sinceMs: this.getStatusBarSinceMs(),
      hasClientId: Boolean(this.settings.clientId.trim()),
    });
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delayMs = Math.max(5, this.settings.reconnectIntervalSeconds) * 1000;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect && this.connectionState === ConnectionState.Disconnected) {
        void this.connect({ manual: false });
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearPresenceDebounceTimer(): void {
    if (this.presenceDebounceTimer !== null) {
      clearTimeout(this.presenceDebounceTimer);
      this.presenceDebounceTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearReconnectTimer();
    this.clearPresenceDebounceTimer();
    if (this.clientIdDebounceTimer !== null) {
      clearTimeout(this.clientIdDebounceTimer);
      this.clientIdDebounceTimer = null;
    }
  }

  private destroyRpcClient(): void {
    if (this.rpcClient) {
      this.rpcClient.destroy();
      this.rpcClient = null;
    }
  }

  private notify(message: string): void {
    if (this.settings.showNotices) {
      new Notice(message);
    }
  }
}
