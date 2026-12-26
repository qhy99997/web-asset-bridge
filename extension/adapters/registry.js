import { createErrorPayload, ErrorCode } from "../shared/errors.js";

const ADAPTER_CHECK_TIMEOUT_MS = 9500;

export class SiteAdapterRegistry {
  constructor() {
    this.adapters = new Map();
  }

  register(adapter) {
    this.adapters.set(adapter.siteId, adapter);
  }

  get(siteId) {
    return this.adapters.get(siteId);
  }

  list() {
    return Array.from(this.adapters.values());
  }

  async checkAllReadiness(options) {
    const targets = options?.site
      ? [this.adapters.get(options.site)].filter((a) => a !== undefined)
      : this.list();

    return Promise.all(
      targets.map(async (adapter) => {
        try {
          return await Promise.race([
            adapter.checkReadiness({
              verifyAuth: options?.verifyAuth,
              autoRecover: options?.autoRecover,
              autoOpen: options?.autoOpen,
              allowReload: options?.allowReload
            }),
            new Promise((resolve) =>
              setTimeout(
                () =>
                  resolve({
                    site: adapter.siteId,
                    supportedKinds: adapter.supportedKinds,
                    ready: false,
                    status: "tab_not_ready",
                    checkedAt: new Date().toISOString(),
                    error: createErrorPayload(
                      ErrorCode.TAB_NOT_READY,
                      `${adapter.siteId} 标签页响应超时（可能处于浏览器休眠状态）。`,
                      { userAction: `运行 'wab repair --site ${adapter.siteId}' 或点击弹窗「一键修复与重连」唤醒标签页。` }
                    )
                  }),
                ADAPTER_CHECK_TIMEOUT_MS
              )
            )
          ]);
        } catch (err) {
          return {
            site: adapter.siteId,
            supportedKinds: adapter.supportedKinds,
            ready: false,
            status: "error",
            checkedAt: new Date().toISOString(),
            error: createErrorPayload(
              ErrorCode.INTERNAL_ERROR,
              err instanceof Error ? err.message : String(err)
            )
          };
        }
      })
    );
  }
}
