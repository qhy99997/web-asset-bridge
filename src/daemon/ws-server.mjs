import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

export const WS_OPEN = 1;
export const WS_CLOSING = 2;
export const WS_CLOSED = 3;

function encodeFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf ?? "");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export class LoopbackWebSocket extends EventEmitter {
  constructor(socket, head) {
    super();
    this.socket = socket;
    this.readyState = WS_OPEN;
    this.buffer = Buffer.alloc(0);
    this.fragmentOpcode = null;
    this.fragmentChunks = [];
    this.fragmentBytes = 0;
    this.closeEmitted = false;
    this.closeCode = 1006;
    this.closeReason = Buffer.alloc(0);

    socket.setNoDelay?.(true);
    socket.on("data", (chunk) => this.handleData(chunk));
    socket.on("error", (err) => {
      if (this.listenerCount("error") > 0) this.emit("error", err);
    });
    socket.on("close", () => this.emitCloseOnce());
    socket.on("end", () => this.emitCloseOnce());

    if (head && head.length > 0) {
      this.handleData(head);
    }
  }

  send(data) {
    if (this.readyState !== WS_OPEN || this.socket.destroyed) {
      throw new Error("WebSocket is not open.");
    }
    const isString = typeof data === "string";
    const payload = isString ? Buffer.from(data, "utf8") : Buffer.from(data);
    this.socket.write(encodeFrame(isString ? 0x1 : 0x2, payload));
  }

  ping(data = "") {
    if (this.readyState !== WS_OPEN || this.socket.destroyed) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    this.socket.write(encodeFrame(0x9, payload.subarray(0, 125)));
  }

  pong(data = "") {
    if (this.readyState !== WS_OPEN || this.socket.destroyed) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    this.socket.write(encodeFrame(0xA, payload.subarray(0, 125)));
  }

  close(code = 1000, reason = "") {
    if (this.readyState === WS_CLOSED || this.readyState === WS_CLOSING) return;
    this.readyState = WS_CLOSING;
    this.closeCode = code;
    this.closeReason = Buffer.from(String(reason), "utf8").subarray(0, 123);
    const body = Buffer.allocUnsafe(2 + this.closeReason.length);
    body.writeUInt16BE(code, 0);
    this.closeReason.copy(body, 2);
    try {
      if (!this.socket.destroyed) {
        this.socket.write(encodeFrame(0x8, body), () => {
          this.socket.end();
        });
      }
    } catch {
      this.socket.destroy();
    }
    setTimeout(() => {
      if (!this.socket.destroyed) this.socket.destroy();
    }, 1500).unref?.();
  }

  terminate() {
    this.readyState = WS_CLOSED;
    try {
      this.socket.destroy();
    } catch {
    }
    this.emitCloseOnce();
  }

  emitCloseOnce() {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.readyState = WS_CLOSED;
    this.emit("close", this.closeCode, this.closeReason);
  }

  handleData(chunk) {
    if (this.readyState === WS_CLOSED) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        this.failProtocol(1002, "Unexpected RSV bits");
        return;
      }

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) return;
        payloadLen = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) return;
        const bigLen = this.buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.failProtocol(1009, "Payload too large");
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.failProtocol(1009, "Payload too large");
        return;
      }

      let maskKey = null;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      if (this.buffer.length < offset + payloadLen) return;

      const rawPayload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (maskKey) {
        for (let i = 0; i < rawPayload.length; i++) {
          rawPayload[i] ^= maskKey[i & 3];
        }
      }

      if (!this.dispatchFrame(fin, opcode, rawPayload)) return;
    }
  }

  dispatchFrame(fin, opcode, payload) {
    // Control frames (0x8..0xA)
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) {
        this.failProtocol(1002, "Invalid control frame");
        return false;
      }
      if (opcode === 0x8) {
        if (payload.length >= 2) {
          this.closeCode = payload.readUInt16BE(0);
          this.closeReason = payload.subarray(2);
        } else {
          this.closeCode = 1005;
          this.closeReason = Buffer.alloc(0);
        }
        if (this.readyState === WS_OPEN) {
          this.readyState = WS_CLOSING;
          try {
            this.socket.write(encodeFrame(0x8, payload), () => this.socket.end());
          } catch {
            this.socket.destroy();
          }
        } else {
          this.socket.end();
        }
        this.emitCloseOnce();
        return false;
      }
      if (opcode === 0x9) {
        this.pong(payload);
        this.emit("ping", payload);
        return true;
      }
      if (opcode === 0xA) {
        this.emit("pong", payload);
        return true;
      }
      this.failProtocol(1002, `Unknown control opcode ${opcode}`);
      return false;
    }

    // Data frames (0x0, 0x1, 0x2)
    if (opcode === 0x0) {
      if (this.fragmentOpcode === null) {
        this.failProtocol(1002, "Unexpected continuation frame");
        return false;
      }
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_PAYLOAD_BYTES) {
        this.failProtocol(1009, "Fragmented message exceeds max payload size");
        return false;
      }
      this.fragmentChunks.push(payload);
      if (fin) {
        const merged = Buffer.concat(this.fragmentChunks, this.fragmentBytes);
        const origOp = this.fragmentOpcode;
        this.fragmentOpcode = null;
        this.fragmentChunks = [];
        this.fragmentBytes = 0;
        this.emit("message", origOp === 0x1 ? merged.toString("utf8") : merged);
      }
      return true;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (this.fragmentOpcode !== null) {
        this.failProtocol(1002, "Interleaved data frame before continuation finished");
        return false;
      }
      if (fin) {
        this.emit("message", opcode === 0x1 ? payload.toString("utf8") : payload);
      } else {
        this.fragmentOpcode = opcode;
        this.fragmentChunks = [payload];
        this.fragmentBytes = payload.length;
      }
      return true;
    }

    this.failProtocol(1002, `Unsupported opcode ${opcode}`);
    return false;
  }

  failProtocol(code, reason) {
    this.close(code, reason);
    this.terminate();
  }
}

export class LoopbackWebSocketServer extends EventEmitter {
  constructor() {
    super();
    this.clients = new Set();
  }

  handleUpgrade(req, socket, head, callback) {
    const key = req.headers["sec-websocket-key"];
    const version = req.headers["sec-websocket-version"];
    if (typeof key !== "string" || !key.trim() || version !== "13") {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(`${key.trim()}${WS_GUID}`)
      .digest("base64");

    const headers = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      ""
    ].join("\r\n");

    socket.write(headers);
    const ws = new LoopbackWebSocket(socket, head);
    this.clients.add(ws);
    ws.once("close", () => this.clients.delete(ws));
    if (typeof callback === "function") {
      callback(ws, req);
    } else {
      this.emit("connection", ws, req);
    }
  }

  close(callback) {
    for (const ws of Array.from(this.clients)) {
      try {
        ws.close(1001, "Server closing");
      } catch {
      }
    }
    this.clients.clear();
    if (typeof callback === "function") callback();
  }
}
