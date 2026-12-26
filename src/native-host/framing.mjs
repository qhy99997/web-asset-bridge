const MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024;

export function encodeNativeMessage(payload) {
  const jsonBuf = Buffer.from(JSON.stringify(payload), "utf8");
  if (jsonBuf.length > MAX_NATIVE_MESSAGE_BYTES) {
    throw new Error(`Native message exceeds maximum size of ${MAX_NATIVE_MESSAGE_BYTES} bytes.`);
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(jsonBuf.length, 0);
  return Buffer.concat([header, jsonBuf]);
}

export function createNativeMessageReader(onMessage, onError) {
  let buffer = Buffer.alloc(0);

  return function pushChunk(chunk) {
    buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const msgLen = buffer.readUInt32LE(0);
      if (msgLen === 0) {
        buffer = buffer.subarray(4);
        continue;
      }
      if (msgLen > MAX_NATIVE_MESSAGE_BYTES) {
        buffer = Buffer.alloc(0);
        onError?.(new Error(`Incoming native message too large: ${msgLen} bytes.`));
        return;
      }
      if (buffer.length < 4 + msgLen) return;
      const bodyBuf = buffer.subarray(4, 4 + msgLen);
      buffer = buffer.subarray(4 + msgLen);
      try {
        const parsed = JSON.parse(bodyBuf.toString("utf8"));
        onMessage(parsed);
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  };
}
