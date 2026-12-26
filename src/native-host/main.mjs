import { createNativeMessageReader, encodeNativeMessage } from "./framing.mjs";
import { handleNativeRequest } from "./handler.mjs";

export function runNativeHostMain() {
  let queue = Promise.resolve();

  const writeResponse = (payload) => {
    try {
      process.stdout.write(encodeNativeMessage(payload));
    } catch {
    }
  };

  const pushChunk = createNativeMessageReader(
    (msg) => {
      queue = queue.then(async () => {
        try {
          const response = await handleNativeRequest(msg);
          writeResponse(response);
        } catch (err) {
          writeResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      });
    },
    (err) => {
      writeResponse({ ok: false, error: err.message });
    }
  );

  process.stdin.on("data", (chunk) => pushChunk(chunk));
  process.stdin.on("end", () => {
    void queue.finally(() => process.exit(0));
  });
  process.stdin.on("error", () => process.exit(1));
}
