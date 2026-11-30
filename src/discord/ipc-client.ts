import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";

export const IpcOpcode = {
  Handshake: 0,
  Frame: 1,
  Close: 2,
  Ping: 3,
  Pong: 4,
} as const;

export type IpcOpcode = (typeof IpcOpcode)[keyof typeof IpcOpcode];

export interface DiscordActivityAssets {
  large_image?: string;
  large_text?: string;
  small_image?: string;
  small_text?: string;
}

export interface DiscordActivityTimestamps {
  start?: number;
  end?: number;
}

export interface DiscordActivityButton {
  label: string;
  url: string;
}

export interface DiscordActivity {
  details?: string;
  state?: string;
  timestamps?: DiscordActivityTimestamps;
  assets?: DiscordActivityAssets;
  buttons?: DiscordActivityButton[];
  instance?: boolean;
}

export interface IpcFrame {
  op: IpcOpcode;
  payload: unknown;
}

export interface IpcDiagnostics {
  activeSocketPath: string | null;
  lastError: string | null;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const DEFAULT_CONNECT_TIMEOUT_MS = 3000;
const DEFAULT_RPC_TIMEOUT_MS = 5000;
const DISCORD_MAX_TEXT_LEN = 128;
const DISCORD_MAX_BUTTON_LABEL_LEN = 32;
const DISCORD_MAX_BUTTONS = 2;

/**
 * Encodes an IPC opcode and JSON-serializable payload into Discord's binary frame format.
 */
export function encodeIpcFrame(op: IpcOpcode, payload: unknown): Buffer {
  const json = JSON.stringify(payload);
  const body = Buffer.from(json, "utf8");
  const frame = Buffer.allocUnsafe(8 + body.length);
  frame.writeUInt32LE(op, 0);
  frame.writeUInt32LE(body.length, 4);
  body.copy(frame, 8);
  return frame;
}

/**
 * Consumes as many complete IPC frames as possible from `buffer`,
 * returning parsed frames and any trailing incomplete bytes.
 */
export function decodeIpcFrames(buffer: Buffer): {
  frames: IpcFrame[];
  remainder: Buffer;
} {
  const frames: IpcFrame[] = [];
  let offset = 0;

  while (offset + 8 <= buffer.length) {
    const op = buffer.readUInt32LE(offset) as IpcOpcode;
    const length = buffer.readUInt32LE(offset + 4);

    if (length > MAX_FRAME_BYTES) {
      throw new Error(`Discord IPC frame exceeded maximum size (${length} bytes)`);
    }

    if (offset + 8 + length > buffer.length) {
      break;
    }

    const rawBody = buffer.subarray(offset + 8, offset + 8 + length).toString("utf8");
    const payload = rawBody.length > 0 ? JSON.parse(rawBody) : null;
    frames.push({ op, payload });
    offset += 8 + length;
  }

  return {
    frames,
    remainder: offset === buffer.length ? Buffer.alloc(0) : buffer.subarray(offset),
  };
}

/**
 * Normalizes strings to satisfy Discord Rich Presence field length constraints (2..128 chars).
 */
export function normalizeDiscordText(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (trimmed.length === 1) {
    return `${trimmed} `;
  }
  if (trimmed.length > DISCORD_MAX_TEXT_LEN) {
    return `${trimmed.slice(0, DISCORD_MAX_TEXT_LEN - 3)}...`;
  }
  return trimmed;
}

/**
 * Validates and normalizes up to 2 Discord Rich Presence buttons.
 */
export function sanitizeDiscordButtons(
  buttons: DiscordActivityButton[] | undefined
): DiscordActivityButton[] | undefined {
  if (!buttons || buttons.length === 0) {
    return undefined;
  }

  const valid: DiscordActivityButton[] = [];
  for (const btn of buttons) {
    const label = btn.label.trim();
    const rawUrl = btn.url.trim();
    if (!label || !rawUrl) {
      continue;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      continue;
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      continue;
    }

    const truncatedLabel =
      label.length > DISCORD_MAX_BUTTON_LABEL_LEN
        ? `${label.slice(0, DISCORD_MAX_BUTTON_LABEL_LEN - 3)}...`
        : label;

    valid.push({
      label: truncatedLabel,
      url: parsedUrl.toString(),
    });

    if (valid.length >= DISCORD_MAX_BUTTONS) {
      break;
    }
  }

  return valid.length > 0 ? valid : undefined;
}

/**
 * Returns candidate Discord IPC socket/pipe paths for the current operating system.
 */
export function getIpcCandidatePaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const candidates: string[] = [];

  if (platform === "win32") {
    for (let id = 0; id < 10; id++) {
      candidates.push(`\\\\?\\pipe\\discord-ipc-${id}`);
    }
    return candidates;
  }

  const baseDirs = [
    env.XDG_RUNTIME_DIR,
    env.TMPDIR,
    env.TMP,
    env.TEMP,
    "/tmp",
  ].filter((dir): dir is string => Boolean(dir && dir.length > 0));

  const uniqueDirs = Array.from(new Set(baseDirs));
  const subdirs = [
    "",
    "app/com.discordapp.Discord",
    "app/com.discordapp.DiscordCanary",
    "snap.discord",
    "snap.discord-canary",
  ];

  for (let id = 0; id < 10; id++) {
    for (const dir of uniqueDirs) {
      for (const sub of subdirs) {
        const targetDir = sub ? path.join(dir, sub) : dir;
        candidates.push(path.join(targetDir, `discord-ipc-${id}`));
      }
    }
  }

  return Array.from(new Set(candidates));
}

/**
 * Filters Unix socket paths to those currently present on disk, avoiding sequential timeouts.
 */
export function filterExistingSocketPaths(
  candidates: string[],
  platform: NodeJS.Platform = process.platform,
  existsFn: (targetPath: string) => boolean = fs.existsSync
): string[] {
  if (platform === "win32") {
    return candidates;
  }
  return candidates.filter((candidate) => {
    try {
      return existsFn(candidate);
    } catch {
      return false;
    }
  });
}

export interface IpcTransportSocket {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners(): unknown;
  write(data: Buffer): boolean;
  destroy(): unknown;
}

export interface DiscordIpcClientOptions {
  socketPaths?: string[];
  connectTimeoutMs?: number;
  rpcTimeoutMs?: number;
  createConnection?: (socketPath: string) => IpcTransportSocket;
  onClose?: (hadError: boolean) => void;
  onError?: (error: Error) => void;
}

/**
 * Zero-dependency Discord Local IPC client built directly on Node's `net` module.
 */
export class DiscordIpcClient {
  private socket: IpcTransportSocket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private pending = new Map<string, PendingRequest>();
  private connected = false;
  private destroyed = false;
  private activeSocketPath: string | null = null;
  private lastError: string | null = null;
  private readonly options: DiscordIpcClientOptions;

  constructor(options: DiscordIpcClientOptions = {}) {
    this.options = options;
  }

  public isConnected(): boolean {
    return this.connected && !this.destroyed && this.socket !== null;
  }

  public getDiagnostics(): IpcDiagnostics {
    return {
      activeSocketPath: this.activeSocketPath,
      lastError: this.lastError,
    };
  }

  /**
   * Discovers a running Discord desktop IPC socket and completes the v1 handshake.
   */
  public async connect(clientId: string): Promise<void> {
    if (!clientId.trim()) {
      const error = new Error("Discord Client ID is required");
      this.lastError = error.message;
      throw error;
    }
    if (this.destroyed) {
      const error = new Error("Discord IPC client has been destroyed");
      this.lastError = error.message;
      throw error;
    }

    const rawCandidates = this.options.socketPaths ?? getIpcCandidatePaths();
    const candidates = this.options.createConnection
      ? rawCandidates
      : filterExistingSocketPaths(rawCandidates);

    if (candidates.length === 0) {
      const error = new Error("No active Discord IPC socket found (is Discord running?)");
      this.lastError = error.message;
      throw error;
    }

    let lastError: Error | null = null;

    for (const socketPath of candidates) {
      if (this.destroyed) {
        throw new Error("Discord IPC client was destroyed during connection");
      }

      try {
        await this.connectAndHandshake(socketPath, clientId.trim());
        this.activeSocketPath = socketPath;
        this.lastError = null;
        return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        this.lastError = lastError.message;
        this.cleanupSocket();
      }
    }

    throw lastError ?? new Error("Could not find an active Discord IPC socket");
  }

  /**
   * Updates Discord Rich Presence or clears it when `activity` is null.
   */
  public async setActivity(activity: DiscordActivity | null): Promise<void> {
    if (!this.isConnected()) {
      throw new Error("Not connected to Discord IPC");
    }

    const args: Record<string, unknown> = {
      pid: process.pid,
    };

    if (activity) {
      args.activity = {
        details: normalizeDiscordText(activity.details),
        state: normalizeDiscordText(activity.state),
        timestamps: activity.timestamps,
        assets: activity.assets
          ? {
              large_image: activity.assets.large_image || undefined,
              large_text: normalizeDiscordText(activity.assets.large_text),
              small_image: activity.assets.small_image || undefined,
              small_text: normalizeDiscordText(activity.assets.small_text),
            }
          : undefined,
        buttons: sanitizeDiscordButtons(activity.buttons),
        instance: activity.instance ?? false,
      };
    }

    await this.request("SET_ACTIVITY", args);
  }

  public async clearActivity(): Promise<void> {
    if (!this.isConnected()) {
      return;
    }
    await this.setActivity(null);
  }

  public destroy(): void {
    this.destroyed = true;
    this.connected = false;
    this.activeSocketPath = null;
    this.rejectAllPending(new Error("Discord IPC client destroyed"));
    this.cleanupSocket();
  }

  private async connectAndHandshake(socketPath: string, clientId: string): Promise<void> {
    const timeoutMs = this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const connectFn =
      this.options.createConnection ?? ((targetPath: string) => net.createConnection(targetPath));

    const socket = await new Promise<IpcTransportSocket>((resolve, reject) => {
      const sock = connectFn(socketPath);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`Timed out connecting to ${socketPath}`));
      }, timeoutMs);

      const onError = (err: unknown) => {
        clearTimeout(timer);
        sock.destroy();
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      sock.once("error", onError);
      sock.once("connect", () => {
        clearTimeout(timer);
        sock.removeListener("error", onError);
        resolve(sock);
      });
    });

    this.socket = socket;
    this.buffer = Buffer.alloc(0);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for Discord IPC READY handshake"));
      }, timeoutMs);

      const onReady = () => {
        clearTimeout(timer);
        this.connected = true;
        resolve();
      };

      const onEarlyError = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };

      socket.on("data", (chunk: unknown) => {
        this.handleData(chunk as Buffer, onReady, onEarlyError);
      });

      socket.on("error", (err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        this.lastError = error.message;
        if (!this.connected) {
          onEarlyError(error);
        } else {
          this.options.onError?.(error);
        }
      });

      socket.on("close", (hadError: unknown) => {
        const wasConnected = this.connected;
        this.connected = false;
        this.activeSocketPath = null;
        this.socket = null;
        this.rejectAllPending(new Error("Discord IPC connection closed"));
        if (!wasConnected) {
          onEarlyError(new Error("Discord IPC closed before handshake completed"));
        } else if (!this.destroyed) {
          this.options.onClose?.(Boolean(hadError));
        }
      });

      socket.write(encodeIpcFrame(IpcOpcode.Handshake, { v: 1, client_id: clientId }));
    });
  }

  private handleData(
    chunk: Buffer,
    onReady: () => void,
    onEarlyError: (err: Error) => void
  ): void {
    try {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      const { frames, remainder } = decodeIpcFrames(this.buffer);
      this.buffer = remainder;

      for (const frame of frames) {
        if (frame.op === IpcOpcode.Ping) {
          this.socket?.write(encodeIpcFrame(IpcOpcode.Pong, frame.payload));
          continue;
        }

        if (frame.op === IpcOpcode.Close) {
          const msg =
            typeof frame.payload === "object" &&
            frame.payload !== null &&
            "message" in frame.payload
              ? String((frame.payload as { message?: unknown }).message)
              : "Discord IPC closed connection";
          this.lastError = msg;
          if (!this.connected) {
            onEarlyError(new Error(msg));
          }
          this.cleanupSocket();
          continue;
        }

        if (frame.op !== IpcOpcode.Frame || typeof frame.payload !== "object" || frame.payload === null) {
          continue;
        }

        const msg = frame.payload as {
          cmd?: string;
          evt?: string;
          nonce?: string;
          data?: { message?: string; code?: number };
        };

        if (msg.cmd === "DISPATCH" && msg.evt === "READY") {
          onReady();
          continue;
        }

        if (msg.nonce && this.pending.has(msg.nonce)) {
          const entry = this.pending.get(msg.nonce)!;
          this.pending.delete(msg.nonce);
          clearTimeout(entry.timer);

          if (msg.evt === "ERROR") {
            const err = new Error(
              msg.data?.message ?? `Discord RPC error (${msg.data?.code ?? "unknown"})`
            );
            this.lastError = err.message;
            entry.reject(err);
          } else {
            entry.resolve(msg.data);
          }
        }
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.lastError = error.message;
      if (!this.connected) {
        onEarlyError(error);
      } else {
        this.options.onError?.(error);
      }
    }
  }

  private request(cmd: string, args: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.socket || !this.connected) {
        reject(new Error("Discord IPC socket is not connected"));
        return;
      }

      const nonce = randomUUID();
      const timeoutMs = this.options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;

      const timer = setTimeout(() => {
        this.pending.delete(nonce);
        const err = new Error(`Discord RPC request "${cmd}" timed out`);
        this.lastError = err.message;
        reject(err);
      }, timeoutMs);

      this.pending.set(nonce, { resolve, reject, timer });
      this.socket.write(encodeIpcFrame(IpcOpcode.Frame, { cmd, args, nonce }));
    });
  }

  private rejectAllPending(error: Error): void {
    for (const [nonce, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(nonce);
    }
  }

  private cleanupSocket(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.destroy();
      this.socket = null;
    }
    this.buffer = Buffer.alloc(0);
  }
}
