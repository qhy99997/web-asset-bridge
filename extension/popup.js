"use strict";
(() => {
  const overallBadge = document.getElementById("overall-badge");
  const connMeta = document.getElementById("conn-meta");
  const repairBtn = document.getElementById("repair-btn");
  const repairFeedback = document.getElementById("repair-feedback");

  const flowBadge = document.getElementById("flow-badge");
  const flowChannelBadge = document.getElementById("flow-channel-badge");
  const flowDetail = document.getElementById("flow-detail");
  const openFlowBtn = document.getElementById("open-flow-btn");
  const verifyFlowBtn = document.getElementById("verify-flow-btn");

  const flowMusicBadge = document.getElementById("flowmusic-badge");
  const flowMusicDetail = document.getElementById("flowmusic-detail");
  const openFlowMusicBtn = document.getElementById("open-flowmusic-btn");
  const verifyFlowMusicBtn = document.getElementById("verify-flowmusic-btn");

  const statRunning = document.getElementById("stat-running");
  const statQueued = document.getElementById("stat-queued");
  const statCompleted = document.getElementById("stat-completed");
  const activeJobBox = document.getElementById("active-job-box");
  const errorBox = document.getElementById("error-box");

  const keepaliveToggle = document.getElementById("keepalive-toggle");
  const keepaliveDetail = document.getElementById("keepalive-detail");
  const keepaliveStatus = document.getElementById("keepalive-status");
  const keepaliveNowBtn = document.getElementById("keepalive-now-btn");

  const manualDrawer = document.getElementById("manual-drawer");
  const pairingModeTag = document.getElementById("pairing-mode-tag");
  const addrInput = document.getElementById("addr-input");
  const tokenInput = document.getElementById("token-input");
  const toggleTokenBtn = document.getElementById("toggle-token-btn");
  const saveBtn = document.getElementById("save-btn");
  const saveFeedback = document.getElementById("save-feedback");

  const captureSummaryTag = document.getElementById("capture-summary-tag");
  const captureToggle = document.getElementById("capture-toggle");
  const exportCapturesBtn = document.getElementById("export-captures-btn");
  const clearCapturesBtn = document.getElementById("clear-captures-btn");

  let inputsInitialized = false;
  let stateSeq = 0;
  let lastRenderedSeq = 0;

  function formatShortTime(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function formatTime(iso) {
    const d = iso ? new Date(iso) : new Date();
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
  }

  function withTime(text, iso) {
    const t = formatTime(iso);
    return t ? `${text} · ${t}` : text;
  }

  function setPill(el, text, variant) {
    el.textContent = text;
    el.className = `pill pill-${variant}`;
  }

  function renderIfLatest(seq, state) {
    if (seq < lastRenderedSeq) return;
    lastRenderedSeq = seq;
    renderState(state);
  }

  function renderState(state) {
    if (!inputsInitialized) {
      addrInput.value = `${state.host}:${state.port}`;
      tokenInput.value = state.token ?? "";
      inputsInitialized = true;
    }

    const anySiteReady = Boolean(
      state.flowStatus?.ready || state.flowMusicStatus?.ready || state.sites?.some((s) => s.ready)
    );

    if (state.captureMode) {
      setPill(overallBadge, "REC", "blue");
    } else if (state.connected && anySiteReady) {
      setPill(overallBadge, "OK", "green");
    } else if (state.connected || state.wsState === "connecting") {
      setPill(overallBadge, "WAIT", "amber");
    } else if (state.lastError && state.token) {
      setPill(overallBadge, "ERR", "red");
    } else {
      setPill(overallBadge, "OFF", "gray");
    }

    const modeLabel =
      state.pairingMode === "native"
        ? "自动免密配对"
        : state.pairingMode === "manual"
          ? "手动配对"
          : "未配对";
    pairingModeTag.textContent = modeLabel;

    if (state.connected) {
      connMeta.textContent = `已连接 ${state.host}:${state.port} · ${modeLabel}`;
    } else if (state.wsState === "connecting") {
      connMeta.textContent = `正在连接 ${state.host}:${state.port}...`;
    } else if (!state.token) {
      connMeta.textContent = "等待自动配对或手动填入 Token";
      manualDrawer.open = true;
    } else {
      connMeta.textContent = `守护进程未连接 (${state.host}:${state.port})`;
    }

    // Google Flow card
    const flow = state.flowStatus;
    if (!flow) {
      setPill(flowBadge, "未知", "gray");
      flowChannelBadge.classList.add("hidden");
      flowDetail.textContent = "尚未检测到 Google Flow 标签页（出图时会自动在后台打开）。";
    } else if (flow.ready) {
      setPill(flowBadge, "已登录", "green");
      flowChannelBadge.classList.remove("hidden");
      if (flow.channelReady) {
        setPill(flowChannelBadge, "API 就绪", "green");
        flowDetail.textContent = withTime(
          flow.accountHint ? `账号 ${flow.accountHint} · 通道已预热，可直接高速出图` : "通道已预热，可直接高速出图",
          flow.checkedAt
        );
      } else {
        setPill(flowChannelBadge, "首图自动激活", "blue");
        flowDetail.textContent = withTime(
          flow.accountHint
            ? `账号 ${flow.accountHint} · 首次文生图将自动通过页面激活通道`
            : "已登录，首次文生图将自动通过页面激活通道",
          flow.checkedAt
        );
      }
    } else if (flow.status === "auth_required") {
      setPill(flowBadge, "需登录", "red");
      flowChannelBadge.classList.add("hidden");
      flowDetail.textContent = withTime(flow.error?.message ?? "请在 Flow 页面登录 Google 账号。", flow.checkedAt);
    } else {
      setPill(flowBadge, "未打开", "amber");
      flowChannelBadge.classList.add("hidden");
      flowDetail.textContent = withTime(
        flow.error?.message ?? "未打开 Flow 标签页（直接生图会自动后台打开）。",
        flow.checkedAt
      );
    }

    // Flow Music card
    const fm = state.flowMusicStatus;
    if (!fm) {
      setPill(flowMusicBadge, "未知", "gray");
      flowMusicDetail.textContent = "尚未检测到 Flow Music 标签页（生成音频时会自动后台打开）。";
    } else if (fm.ready) {
      setPill(flowMusicBadge, "已就绪", "green");
      flowMusicDetail.textContent = withTime(
        fm.accountHint ? `账号 ${fm.accountHint} · 会话凭据已就绪` : "Flow Music 会话已就绪",
        fm.checkedAt
      );
    } else if (fm.status === "auth_required") {
      setPill(flowMusicBadge, "需登录", "red");
      flowMusicDetail.textContent = withTime(fm.error?.message ?? "请在 Flow Music 页面登录账号。", fm.checkedAt);
    } else {
      setPill(flowMusicBadge, "待就绪", "amber");
      flowMusicDetail.textContent = withTime(
        fm.error?.message ?? "未打开 Flow Music 标签页（生成音频时会自动后台打开）。",
        fm.checkedAt
      );
    }

    // Queue & live active job progress
    statRunning.textContent = String(state.queue?.running ?? 0);
    statQueued.textContent = String(state.queue?.queued ?? 0);
    statCompleted.textContent = String(state.queue?.completed ?? 0);

    const activeJobs = Array.isArray(state.activeJobs) ? state.activeJobs : [];
    if (activeJobs.length > 0) {
      const top = activeJobs[0];
      const stageText = top.progress?.message || top.progress?.stage || top.status;
      activeJobBox.textContent = `当前任务 [${top.site}/${top.kind}]：${stageText}`;
      activeJobBox.classList.remove("hidden");
    } else {
      activeJobBox.classList.add("hidden");
    }

    if (state.lastError) {
      errorBox.textContent = `最近提示：${state.lastError}`;
      errorBox.classList.remove("hidden");
    } else {
      errorBox.classList.add("hidden");
    }

    const keepaliveOn = Boolean(state.idleKeepalive);
    const [minM, maxM] = Array.isArray(state.idleKeepaliveRangeMinutes)
      ? state.idleKeepaliveRangeMinutes
      : [55, 65];
    const pingMsg = typeof state.keepaliveMessage === "string" && state.keepaliveMessage ? state.keepaliveMessage : "hi";
    keepaliveToggle.checked = keepaliveOn;
    if (keepaliveOn) {
      const parts = [`每 ${minM}–${maxM} 分钟随机发 "${pingMsg}"（仅已开页时执行）`];
      const nextStr = formatShortTime(state.nextKeepaliveAt);
      const lastStr = formatShortTime(state.lastKeepaliveAt);
      if (nextStr) parts.push(`下次 ${nextStr}`);
      if (lastStr) parts.push(`上次 ${lastStr}`);
      keepaliveDetail.textContent = parts.join(" · ");
    } else {
      keepaliveDetail.textContent = `已关闭 · 开启后每 ${minM}–${maxM} 分钟随机向 Flow Agent 发 "${pingMsg}"`;
    }
    if (state.lastKeepaliveDetail) {
      keepaliveStatus.textContent = withTime(state.lastKeepaliveDetail, state.lastKeepaliveAt);
      keepaliveStatus.classList.remove("hidden");
    } else {
      keepaliveStatus.classList.add("hidden");
    }

    captureToggle.checked = Boolean(state.captureMode);
    captureSummaryTag.textContent = state.captureMode
      ? `录制中 · ${state.captureCount ?? 0} 条`
      : `${state.captureCount ?? 0} 条`;
  }

  async function sendBg(payload) {
    return await chrome.runtime.sendMessage(payload);
  }

  async function loadLiveState(forceRefresh = true) {
    const seq = ++stateSeq;
    try {
      const state = await sendBg({ type: "popup:get_state", forceRefresh });
      if (state?.ok) renderIfLatest(seq, state);
    } catch {
    }
  }

  repairBtn.addEventListener("click", async () => {
    const seq = ++stateSeq;
    repairBtn.disabled = true;
    repairBtn.textContent = "正在自动修复与重连...";
    repairFeedback.textContent = "同步配对凭据 → 拉起守护进程 → 重注标签页脚本...";
    repairFeedback.classList.remove("hidden");
    try {
      const res = await sendBg({ type: "popup:repair_all", autoOpen: false });
      if (res?.ok) {
        renderIfLatest(seq, res);
        repairFeedback.textContent = res.connected
          ? "修复完成：已连接守护进程并刷新站点状态。"
          : "已尝试修复，请确认已运行 wab setup 注册自动配对或在下方手动粘贴 Token。";
      } else {
        repairFeedback.textContent = `修复失败：${res?.error ?? "未知错误"}`;
      }
    } catch (err) {
      repairFeedback.textContent = `修复异常：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      repairBtn.disabled = false;
      repairBtn.textContent = "一键修复与重连";
    }
  });

  verifyFlowBtn.addEventListener("click", async () => {
    const seq = ++stateSeq;
    verifyFlowBtn.disabled = true;
    verifyFlowBtn.textContent = "检测中...";
    try {
      const res = await sendBg({ type: "popup:verify_flow" });
      if (res?.ok) renderIfLatest(seq, res);
    } finally {
      verifyFlowBtn.disabled = false;
      verifyFlowBtn.textContent = "刷新检测";
    }
  });

  openFlowBtn.addEventListener("click", async () => {
    try {
      await sendBg({ type: "popup:open_flow" });
    } catch {
    }
  });

  verifyFlowMusicBtn.addEventListener("click", async () => {
    const seq = ++stateSeq;
    verifyFlowMusicBtn.disabled = true;
    verifyFlowMusicBtn.textContent = "检测中...";
    try {
      const res = await sendBg({ type: "popup:verify_flowmusic" });
      if (res?.ok) renderIfLatest(seq, res);
    } finally {
      verifyFlowMusicBtn.disabled = false;
      verifyFlowMusicBtn.textContent = "刷新检测";
    }
  });

  openFlowMusicBtn.addEventListener("click", async () => {
    try {
      await sendBg({ type: "popup:open_flowmusic" });
    } catch {
    }
  });

  toggleTokenBtn.addEventListener("click", () => {
    const hidden = tokenInput.type === "password";
    tokenInput.type = hidden ? "text" : "password";
    toggleTokenBtn.textContent = hidden ? "隐藏" : "显示";
  });

  saveBtn.addEventListener("click", async () => {
    const seq = ++stateSeq;
    const rawAddr = addrInput.value.trim() || "127.0.0.1:18923";
    const [rawHost, rawPort] = rawAddr.split(":");
    const host = (rawHost || "127.0.0.1").trim();
    const port = Number(rawPort || "18923");
    const token = tokenInput.value.trim();
    saveFeedback.textContent = "保存中...";
    try {
      const res = await sendBg({ type: "popup:save_config", host, port, token });
      if (res?.ok) {
        saveFeedback.textContent = res.connected ? "已连接" : "已保存，等待重连";
        renderIfLatest(seq, res);
      } else {
        saveFeedback.textContent = res?.error ?? "保存失败";
      }
    } catch (err) {
      saveFeedback.textContent = err instanceof Error ? err.message : "保存失败";
    }
  });

  keepaliveToggle.addEventListener("change", async () => {
    const seq = ++stateSeq;
    keepaliveToggle.disabled = true;
    try {
      const res = await sendBg({ type: "popup:set_idle_keepalive", enabled: keepaliveToggle.checked });
      if (res?.ok) renderIfLatest(seq, res);
    } catch {
    } finally {
      keepaliveToggle.disabled = false;
    }
  });

  async function triggerKeepaliveTest() {
    const seq = ++stateSeq;
    keepaliveNowBtn.disabled = true;
    keepaliveStatus.textContent = "正在通过 API 静默向 Flow Agent 发送 \"hi\"...";
    keepaliveStatus.classList.remove("hidden");
    try {
      const res = await sendBg({ type: "popup:trigger_keepalive_now", preferDom: false });
      if (res?.ok) {
        renderIfLatest(seq, res);
        const kr = res.keepaliveResult;
        if (kr?.message) {
          keepaliveStatus.textContent = withTime(kr.message, res.lastKeepaliveAt);
          keepaliveStatus.classList.remove("hidden");
        }
      } else {
        keepaliveStatus.textContent = `保活执行失败：${res?.error ?? "未知错误"}`;
        keepaliveStatus.classList.remove("hidden");
      }
    } catch (err) {
      keepaliveStatus.textContent = `保活执行异常：${err instanceof Error ? err.message : String(err)}`;
      keepaliveStatus.classList.remove("hidden");
    } finally {
      keepaliveNowBtn.disabled = false;
    }
  }

  keepaliveNowBtn.addEventListener("click", () => {
    void triggerKeepaliveTest();
  });

  captureToggle.addEventListener("change", async () => {
    const seq = ++stateSeq;
    try {
      const res = await sendBg({ type: "popup:set_capture_mode", enabled: captureToggle.checked });
      if (res?.ok) renderIfLatest(seq, res);
    } catch {
    }
  });

  exportCapturesBtn.addEventListener("click", async () => {
    const data = await sendBg({ type: "popup:export_captures" });
    if (!data?.ok) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `wab-capture-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  clearCapturesBtn.addEventListener("click", async () => {
    const seq = ++stateSeq;
    try {
      const res = await sendBg({ type: "popup:clear_captures" });
      if (res?.ok) renderIfLatest(seq, res);
    } catch {
    }
  });

  void loadLiveState(true);
})();
