import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  decodeIpcFrames,
  DiscordIpcClient,
  encodeIpcFrame,
  filterExistingSocketPaths,
  getIpcCandidatePaths,
  IpcOpcode,
  type IpcTransportSocket,
  normalizeDiscordText,
  sanitizeDiscordButtons,
} from "../src/discord/ipc-client.ts";

class InMemoryIpcSocket extends EventEmitter implements IpcTransportSocket {
  private readonly onWrite: (data: Buffer) => void;

  constructor(onWrite: (data: Buffer) => void) {
    super();
    this.onWrite = onWrite;
  }

  write(data: Buffer): boolean {
    this.onWrite(data);
    return true;
  }

  destroy(): void {
    this.emit("close", false);
  }
}

test("encodeIpcFrame and decodeIpcFrames handle single and fragmented frames", () => {
  const frameA = encodeIpcFrame(IpcOpcode.Handshake, { v: 1, client_id: "12345" });
  const frameB = encodeIpcFrame(IpcOpcode.Frame, { cmd: "SET_ACTIVITY", nonce: "abc" });
  const combined = Buffer.concat([frameA, frameB]);

  const firstHalf = combined.subarray(0, 10);
  const res1 = decodeIpcFrames(firstHalf);
  assert.equal(res1.frames.length, 0);
  assert.equal(res1.remainder.length, 10);

  const res2 = decodeIpcFrames(Buffer.concat([res1.remainder, combined.subarray(10)]));
  assert.equal(res2.frames.length, 2);
  assert.equal(res2.remainder.length, 0);
  assert.equal(res2.frames[0].op, IpcOpcode.Handshake);
  assert.deepEqual(res2.frames[0].payload, { v: 1, client_id: "12345" });
  assert.equal(res2.frames[1].op, IpcOpcode.Frame);
  assert.deepEqual(res2.frames[1].payload, { cmd: "SET_ACTIVITY", nonce: "abc" });
});

test("normalizeDiscordText enforces Discord min/max length rules", () => {
  assert.equal(normalizeDiscordText(undefined), undefined);
  assert.equal(normalizeDiscordText("   "), undefined);
  assert.equal(normalizeDiscordText("A"), "A ");
  assert.equal(normalizeDiscordText("Valid text"), "Valid text");

  const longInput = "x".repeat(150);
  const normalized = normalizeDiscordText(longInput);
  assert.ok(normalized);
  assert.equal(normalized.length, 128);
  assert.ok(normalized.endsWith("..."));
});

test("sanitizeDiscordButtons validates URLs, truncates labels, and caps at 2", () => {
  const buttons = sanitizeDiscordButtons([
    { label: "Invalid JS", url: "javascript:alert(1)" },
    { label: "  Missing URL ", url: "" },
    { label: "A".repeat(40), url: "https://example.com/garden" },
    { label: "GitHub", url: "http://github.com/test" },
    { label: "Ignored Third", url: "https://example.org" },
  ]);

  assert.ok(buttons);
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].label.length, 32);
  assert.ok(buttons[0].label.endsWith("..."));
  assert.equal(buttons[0].url, "https://example.com/garden");
  assert.equal(buttons[1].label, "GitHub");
  assert.equal(buttons[1].url, "http://github.com/test");
});

test("getIpcCandidatePaths and filterExistingSocketPaths work across platforms", () => {
  const winPaths = getIpcCandidatePaths("win32", {});
  assert.equal(winPaths[0], "\\\\?\\pipe\\discord-ipc-0");
  assert.equal(winPaths.length, 10);
  assert.equal(
    filterExistingSocketPaths(winPaths, "win32", () => false).length,
    10
  );

  const macPaths = getIpcCandidatePaths("darwin", { TMPDIR: "/var/folders/test" });
  assert.ok(macPaths.includes("/var/folders/test/discord-ipc-0"));
  assert.ok(macPaths.includes("/tmp/discord-ipc-0"));

  const filtered = filterExistingSocketPaths(
    macPaths,
    "darwin",
    (target) => target === "/tmp/discord-ipc-0"
  );
  assert.deepEqual(filtered, ["/tmp/discord-ipc-0"]);
});

test("DiscordIpcClient completes handshake, buttons, diagnostics, PING/PONG, and CLEAR_ACTIVITY", async () => {
  const receivedFrames: Array<{ op: IpcOpcode; payload: Record<string, unknown> }> = [];
  let serverBuf = Buffer.alloc(0);

  const client = new DiscordIpcClient({
    socketPaths: ["mock-ipc-0"],
    createConnection: () => {
      const sock = new InMemoryIpcSocket((chunk) => {
        serverBuf = Buffer.concat([serverBuf, chunk]);
        const { frames, remainder } = decodeIpcFrames(serverBuf);
        serverBuf = remainder;

        for (const frame of frames) {
          receivedFrames.push({
            op: frame.op,
            payload: frame.payload as Record<string, unknown>,
          });

          if (frame.op === IpcOpcode.Handshake) {
            queueMicrotask(() => {
              sock.emit(
                "data",
                encodeIpcFrame(IpcOpcode.Frame, {
                  cmd: "DISPATCH",
                  evt: "READY",
                  data: { v: 1 },
                })
              );
              sock.emit("data", encodeIpcFrame(IpcOpcode.Ping, { hello: "world" }));
            });
          } else if (frame.op === IpcOpcode.Frame) {
            const req = frame.payload as { cmd: string; nonce: string };
            queueMicrotask(() => {
              sock.emit(
                "data",
                encodeIpcFrame(IpcOpcode.Frame, {
                  cmd: req.cmd,
                  nonce: req.nonce,
                  data: {},
                })
              );
            });
          }
        }
      });

      queueMicrotask(() => sock.emit("connect"));
      return sock;
    },
  });

  try {
    await client.connect("999999999999999999");
    assert.equal(client.isConnected(), true);
    assert.deepEqual(client.getDiagnostics(), {
      activeSocketPath: "mock-ipc-0",
      lastError: null,
    });

    await client.setActivity({
      details: "Editing Plan",
      state: "Vault: Personal",
      timestamps: { start: 1700000000 },
      assets: { large_image: "obsidian-logo", large_text: "Obsidian" },
      buttons: [{ label: "Site", url: "https://example.com" }],
    });

    await client.clearActivity();

    assert.equal(receivedFrames[0].op, IpcOpcode.Handshake);
    assert.deepEqual(receivedFrames[0].payload, {
      v: 1,
      client_id: "999999999999999999",
    });

    const setFrame = receivedFrames.find(
      (f) =>
        f.op === IpcOpcode.Frame &&
        f.payload.cmd === "SET_ACTIVITY" &&
        (f.payload.args as Record<string, unknown>).activity
    );
    assert.ok(setFrame);
    const activity = (setFrame.payload.args as { activity: { buttons?: unknown[] } }).activity;
    assert.deepEqual(activity.buttons, [{ label: "Site", url: "https://example.com/" }]);

    const pongFrame = receivedFrames.find((f) => f.op === IpcOpcode.Pong);
    assert.ok(pongFrame);
    assert.deepEqual(pongFrame.payload, { hello: "world" });

    const clearFrame = receivedFrames.findLast(
      (f) => f.op === IpcOpcode.Frame && f.payload.cmd === "SET_ACTIVITY"
    );
    assert.ok(clearFrame);
    assert.equal((clearFrame.payload.args as Record<string, unknown>).activity, undefined);
  } finally {
    client.destroy();
  }
});
