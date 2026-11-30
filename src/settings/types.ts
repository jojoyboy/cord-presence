export const ConnectionState = {
  Disconnected: "disconnected",
  Connecting: "connecting",
  Connected: "connected",
} as const;

export type ConnectionState =
  (typeof ConnectionState)[keyof typeof ConnectionState];

export type PrivacyBehavior = "generic" | "clear";
export type IdleTimerBehavior = "keep" | "pause" | "reset";

export interface CordPresenceSettings {
  // Discord connection & assets
  clientId: string;
  connectOnStart: boolean;
  autoReconnect: boolean;
  reconnectIntervalSeconds: number;
  largeImageKey: string;
  largeImageText: string;
  smallImageKey: string;
  smallImageText: string;

  // Custom Discord RPC buttons (up to 2)
  button1Label: string;
  button1Url: string;
  button2Label: string;
  button2Url: string;

  // Presence display & templates
  showVaultName: boolean;
  showFileName: boolean;
  showFileExtension: boolean;
  customVaultName: string;
  detailsTemplate: string;
  stateTemplate: string;
  noFileDetails: string;
  useSessionTimer: boolean;

  // Privacy
  privacyMode: boolean;
  privacyBehavior: PrivacyBehavior;
  privacyDetails: string;
  privacyState: string;
  ignoredFolders: string;
  ignoredTags: string;

  // Idle detection
  enableIdleDetection: boolean;
  idleTimeoutMinutes: number;
  idleDetails: string;
  idleState: string;
  idleTimerBehavior: IdleTimerBehavior;

  // Status bar & notices
  showStatusBar: boolean;
  autoHideStatusBar: boolean;
  showConnectionTimer: boolean;
  showNotices: boolean;
}

export const DEFAULT_CLIENT_ID = "1576894906062995546";

export const DEFAULT_SETTINGS: CordPresenceSettings = {
  clientId: DEFAULT_CLIENT_ID,
  connectOnStart: true,
  autoReconnect: true,
  reconnectIntervalSeconds: 15,
  largeImageKey: "obsidian-logo",
  largeImageText: "Obsidian",
  smallImageKey: "",
  smallImageText: "",

  button1Label: "",
  button1Url: "",
  button2Label: "",
  button2Url: "",

  showVaultName: true,
  showFileName: true,
  showFileExtension: false,
  customVaultName: "",
  detailsTemplate: "Editing {{file}}",
  stateTemplate: "Vault: {{vault}}",
  noFileDetails: "Browsing vault",
  useSessionTimer: false,

  privacyMode: false,
  privacyBehavior: "generic",
  privacyDetails: "Editing notes",
  privacyState: "Working in a private vault",
  ignoredFolders: "",
  ignoredTags: "",

  enableIdleDetection: true,
  idleTimeoutMinutes: 5,
  idleDetails: "Idle in Obsidian",
  idleState: "Vault: {{vault}}",
  idleTimerBehavior: "reset",

  showStatusBar: true,
  autoHideStatusBar: false,
  showConnectionTimer: true,
  showNotices: true,
};
