import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { LoopbackWebSocketServer } from "../src/daemon/ws-server.mjs";

test("LoopbackWebSocketServer interoperates with Node native WebSocket across small, unicode, and >65KB frames", async () => {
  const wss = new LoopbackWebSocketServer();
  const received = [];
  let serverCloseCode = null;

  wss.on("connection", (ws) => {
    ws.on("message", (msg) => {
      received.push(msg);
      ws.send(`echo:${msg.length}:${msg.slice(0, 12)}`);
    });
    ws.on("close", (code) => {
      serverCloseCode = code;
    });
  });

  const server = http.createServer();
  server.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const replies = [];
    await new Promise((resolve, reject) => {
      client.addEventListener("open", resolve, { once: true });
      client.addEventListener("error", reject, { once: true });
    });

    client.addEventListener("message", (ev) => replies.push(String(ev.data)));

    const largePayload = "X".repeat(72_000);
    const unicodePayload = "你好，Web Asset Bridge 🎵🖼️";
    client.send("hello");
    client.send(unicodePayload);
    client.send(largePayload);

    const deadline = Date.now() + 3000;
    while (replies.length < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.equal(received.length, 3);
    assert.equal(received[0], "hello");
    assert.equal(received[1], unicodePayload);
    assert.equal(received[2].length, 72_000);
    assert.equal(replies[0], "echo:5:hello");
    assert.equal(replies[2], "echo:72000:XXXXXXXXXXXX");

    const closed = new Promise((resolve) => client.addEventListener("close", resolve, { once: true }));
    client.close(1000, "done");
    await closed;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(serverCloseCode, 1000);
  } finally {
    wss.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
