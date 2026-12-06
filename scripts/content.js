(() => {
  const browser = globalThis.browser ?? globalThis.chrome;
  if (window.__TAB_VOLUME_BRIDGE__) return;
  window.__TAB_VOLUME_BRIDGE__ = true;

  const PAGE_MSG = "tab-volume:page";
  const PAGE_REPLY = "tab-volume:bridge";

  const state = { volume: 1, muted: false };

  const pageApi = () => {
    try {
      return window.wrappedJSObject?.__TAB_VOLUME__ ?? null;
    } catch {
      return null;
    }
  };

  const push = () => {
    const payload = { volume: state.volume, muted: state.muted };
    const api = pageApi();

    if (api && typeof api.set === "function") {
      try {
        if (typeof cloneInto === "function") {
          api.set(cloneInto(payload, window.wrappedJSObject));
        } else {
          api.set(payload);
        }
      } catch {
        try {
          api.set(payload.volume, payload.muted);
        } catch {
        }
      }
    }

    window.postMessage({ type: PAGE_MSG, ...payload }, "*");
  };

  const injectHook = () => {
    try {
      const root = document.documentElement;
      if (!root || root.dataset.tvInjected) return;
      root.dataset.tvInjected = "1";

      const script = document.createElement("script");
      script.src = browser.runtime.getURL("scripts/page-hook.js");
      script.async = false;
      script.addEventListener(
        "load",
        () => {
          script.remove();
          push();
        },
        { once: true }
      );
      root.appendChild(script);
    } catch {
    }
  };

  const apply = (stored) => {
    if (!stored) return;
    if (typeof stored.volume === "number") state.volume = stored.volume;
    if (typeof stored.muted === "boolean") state.muted = stored.muted;
    push();
  };

  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return;

    if (message.type === "tab-volume:query") {
      try {
        const live = pageApi()?.get?.();
        if (live && typeof live.volume === "number") {
          state.volume = live.volume;
          state.muted = Boolean(live.muted);
        }
      } catch {
      }
      sendResponse({ volume: state.volume, muted: state.muted });
      return;
    }

    if (message.type !== "tab-volume:set") return;
    if (typeof message.volume === "number") state.volume = message.volume;
    if (typeof message.muted === "boolean") state.muted = message.muted;
    injectHook();
    push();
    sendResponse({ ok: true });
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.type === PAGE_REPLY && event.data.ready) push();
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) push();
  });

  injectHook();
  browser.runtime.sendMessage({ type: "tab-volume:get" }).then(apply).catch(() => {});
  push();
  setTimeout(push, 100);
  setTimeout(push, 1000);
})();
