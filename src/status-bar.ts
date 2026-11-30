import { ConnectionState, IdleTimerBehavior } from "./settings/types";

export function formatElapsedTime(elapsedMs: number): string {
  const safeMs = Math.max(0, elapsedMs);
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => n.toString().padStart(2, "0");
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export class StatusBar {
  private readonly containerEl: HTMLElement;
  private readonly dotEl: HTMLSpanElement;
  private readonly labelEl: HTMLSpanElement;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private state: ConnectionState = ConnectionState.Disconnected;
  private isIdle = false;
  private collapsed = false;

  constructor(statusBarEl: HTMLElement) {
    this.containerEl = statusBarEl;
    this.containerEl.addClass("cord-presence-status");
    this.containerEl.setAttr("role", "button");
    this.containerEl.setAttr("tabindex", "0");

    this.dotEl = this.containerEl.createSpan({ cls: "cord-presence-dot" });
    this.labelEl = this.containerEl.createSpan({ cls: "cord-presence-label" });
  }

  public update(options: {
    visible: boolean;
    state: ConnectionState;
    isIdle: boolean;
    idleTimerBehavior: IdleTimerBehavior;
    autoHide: boolean;
    showTimer: boolean;
    sinceMs: number;
    hasClientId: boolean;
  }): void {
    this.clearHideTimer();
    this.state = options.state;
    this.isIdle = options.isIdle;
    this.collapsed = false;

    if (!options.visible) {
      this.containerEl.addClass("is-hidden");
      return;
    }

    this.containerEl.removeClass("is-hidden");
    this.containerEl.removeClass(
      "is-connected",
      "is-connecting",
      "is-disconnected",
      "is-idle"
    );

    switch (options.state) {
      case ConnectionState.Connected: {
        this.containerEl.addClass(options.isIdle ? "is-idle" : "is-connected");
        const shouldShowTimer =
          options.showTimer && !(options.isIdle && options.idleTimerBehavior === "pause");
        const suffix = shouldShowTimer
          ? ` (${formatElapsedTime(Date.now() - options.sinceMs)})`
          : "";
        const prefix = options.isIdle ? "Discord: Idle" : "Discord: Connected";
        this.labelEl.setText(`${prefix}${suffix}`);
        this.containerEl.setAttr("aria-label", "CordPresence: Click to disconnect from Discord");

        if (options.autoHide) {
          this.hideTimer = setTimeout(() => {
            if (this.state === ConnectionState.Connected) {
              this.collapsed = true;
              this.labelEl.setText(this.isIdle ? "Idle" : "");
            }
          }, 8000);
        }
        break;
      }

      case ConnectionState.Connecting:
        this.containerEl.addClass("is-connecting");
        this.labelEl.setText("Discord: Connecting...");
        this.containerEl.setAttr("aria-label", "CordPresence: Connecting to Discord");
        break;

      case ConnectionState.Disconnected:
        this.containerEl.addClass("is-disconnected");
        this.labelEl.setText(
          options.hasClientId ? "Discord: Offline" : "Discord: Set Client ID"
        );
        this.containerEl.setAttr(
          "aria-label",
          options.hasClientId
            ? "CordPresence: Click to connect to Discord"
            : "CordPresence: Open settings to configure Discord Client ID"
        );
        break;
    }
  }

  public refreshTimer(
    sinceMs: number,
    showTimer: boolean,
    isIdle: boolean,
    idleTimerBehavior: IdleTimerBehavior
  ): void {
    if (this.state !== ConnectionState.Connected || !showTimer || this.collapsed) {
      return;
    }
    if (isIdle && idleTimerBehavior === "pause") {
      this.labelEl.setText("Discord: Idle");
      return;
    }
    const prefix = isIdle ? "Discord: Idle" : "Discord: Connected";
    this.labelEl.setText(`${prefix} (${formatElapsedTime(Date.now() - sinceMs)})`);
  }

  public destroy(): void {
    this.clearHideTimer();
    this.dotEl.remove();
    this.labelEl.remove();
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }
}
