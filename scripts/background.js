const browser = globalThis.browser ?? globalThis.chrome;
const action = browser.browserAction ?? browser.action;

const DEFAULT = Object.freeze({ volume: 1, muted: false });

const tabState = new Map();

const clamp01 = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
};

const peekState = (tabId) => {
  const saved = tabState.get(tabId);
  return saved ? { ...saved } : null;
};

const getState = (tabId) => {
  if (!tabState.has(tabId)) {
    tabState.set(tabId, { volume: DEFAULT.volume, muted: DEFAULT.muted });
  }
  return tabState.get(tabId);
};

const persist = async () => {
  const payload = {};
  for (const [id, state] of tabState) {
    payload[String(id)] = state;
  }
  try {
    await browser.storage.session.set({ tabVolumes: payload });
  } catch {
  }
};

const updateBadge = (tabId, state) => {
  const percent = Math.round(state.volume * 100);
  const text = state.muted ? "M" : percent === 100 ? "" : String(percent);
  try {
    action.setBadgeText({ tabId, text });
    action.setBadgeBackgroundColor({
      tabId,
      color: state.muted || state.volume === 0 ? "#B3261E" : "#353535",
    });
    action.setTitle({
      tabId,
      title: state.muted ? "Tab Volume — muted" : `Tab Volume — ${percent}%`,
    });
  } catch {
  }
};

const syncBrowserMute = async (tabId, state) => {
  try {
    const shouldMute = Boolean(state.muted);
    const tab = await browser.tabs.get(tabId);
    const currently = Boolean(tab.mutedInfo?.muted);
    if (currently !== shouldMute) {
      await browser.tabs.update(tabId, { muted: shouldMute });
    }
  } catch {
  }
};

const broadcast = async (tabId, state) => {
  const message = {
    type: "tab-volume:set",
    volume: state.volume,
    muted: state.muted,
  };

  try {
    const frames = await browser.webNavigation.getAllFrames({ tabId });
    if (frames?.length) {
      await Promise.all(
        frames.map((frame) =>
          browser.tabs.sendMessage(tabId, message, { frameId: frame.frameId }).catch(() => {})
        )
      );
      return;
    }
  } catch {
  }

  try {
    await browser.tabs.sendMessage(tabId, message);
  } catch {
  }
};

const queryTabContentState = async (tabId) => {
  try {
    const frames = await browser.webNavigation.getAllFrames({ tabId });
    const targets = frames?.length ? frames : [{ frameId: 0 }];
    for (const frame of targets) {
      try {
        const reply = await browser.tabs.sendMessage(
          tabId,
          { type: "tab-volume:query" },
          { frameId: frame.frameId }
        );
        if (reply && typeof reply.volume === "number") {
          return {
            volume: clamp01(reply.volume),
            muted: Boolean(reply.muted),
          };
        }
      } catch {
      }
    }
  } catch {
    try {
      const reply = await browser.tabs.sendMessage(tabId, { type: "tab-volume:query" });
      if (reply && typeof reply.volume === "number") {
        return {
          volume: clamp01(reply.volume),
          muted: Boolean(reply.muted),
        };
      }
    } catch {
    }
  }
  return null;
};

const resolveState = async (tabId) => {
  const existing = peekState(tabId);
  if (existing) return existing;

  const fromTab = await queryTabContentState(tabId);
  if (fromTab) {
    tabState.set(tabId, fromTab);
    await persist();
    updateBadge(tabId, fromTab);
    return { ...fromTab };
  }

  return { ...DEFAULT };
};

const setState = async (tabId, patch) => {
  const state = getState(tabId);

  if (typeof patch.volume === "number") {
    state.volume = clamp01(patch.volume);
  }
  if (typeof patch.muted === "boolean") {
    state.muted = patch.muted;
  }
  if (typeof patch.volume === "number" && patch.volume > 0 && patch.muted !== true) {
    state.muted = false;
  }

  tabState.set(tabId, state);
  await persist();
  await syncBrowserMute(tabId, state);
  await broadcast(tabId, state);
  updateBadge(tabId, state);
  try {
    await browser.runtime.sendMessage({
      type: "tab-volume:changed",
      tabId,
      volume: state.volume,
      muted: state.muted,
    });
  } catch {
  }
  return { ...state };
};

const loadPersisted = async () => {
  try {
    const { tabVolumes } = await browser.storage.session.get("tabVolumes");
    if (!tabVolumes || typeof tabVolumes !== "object") return;
    for (const [key, value] of Object.entries(tabVolumes)) {
      const tabId = Number(key);
      if (!Number.isFinite(tabId)) continue;
      tabState.set(tabId, {
        volume: typeof value.volume === "number" ? clamp01(value.volume) : 1,
        muted: Boolean(value.muted),
      });
    }
  } catch {
  }
};

const restoreUi = async () => {
  for (const [tabId, state] of tabState) {
    updateBadge(tabId, state);
    broadcast(tabId, state).catch(() => {});
  }
};

const ready = loadPersisted().then(restoreUi);

const handleMessage = (message, sender) => {
  if (!message?.type) return undefined;

  if (message.type === "tab-volume:get") {
    const tabId = sender.tab?.id;
    if (tabId == null) return Promise.resolve({ ...DEFAULT });
    return ready.then(() => resolveState(tabId));
  }

  if (message.type === "tab-volume:get-active") {
    return ready.then(async () => {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return { ...DEFAULT, tabId: null };
      const state = await resolveState(tab.id);
      return {
        ...state,
        tabId: tab.id,
        title: tab.title || "",
        url: tab.url || "",
      };
    });
  }

  if (message.type === "tab-volume:list") {
    return ready.then(async () => {
      const tabs = await browser.tabs.query({ currentWindow: true });
      const entries = [];

      for (const tab of tabs) {
        if (tab.id == null) continue;

        const browserMuted = Boolean(tab.mutedInfo?.muted);
        let saved = peekState(tab.id);
        if (!saved && (tab.audible || browserMuted)) {
          const resolved = await resolveState(tab.id);
          saved = peekState(tab.id) || (
            resolved.volume !== DEFAULT.volume || resolved.muted ? resolved : null
          );
        }

        const volume = saved ? saved.volume : DEFAULT.volume;
        const muted = saved ? saved.muted : DEFAULT.muted;
        const customized = Boolean(saved) && (saved.volume !== 1 || saved.muted);

        if (!tab.audible && !browserMuted && !customized) continue;

        entries.push({
          tabId: tab.id,
          title: tab.title || "",
          url: tab.url || "",
          favIconUrl: tab.favIconUrl || "",
          audible: Boolean(tab.audible),
          volume,
          muted: muted || browserMuted,
        });
      }

      entries.sort((a, b) => {
        if (a.audible !== b.audible) return a.audible ? -1 : 1;
        return String(a.title).localeCompare(String(b.title));
      });
      return entries;
    });
  }

  if (message.type === "tab-volume:update") {
    return ready.then(async () => {
      let tabId = message.tabId;
      if (tabId == null) {
        const [tab] = await browser.tabs.query({
          active: true,
          currentWindow: true,
        });
        tabId = tab?.id;
      }
      if (tabId == null) throw new Error("No active tab");
      return setState(tabId, message);
    });
  }

  return undefined;
};

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const response = handleMessage(message, sender);
  if (!response) return undefined;
  Promise.resolve(response).then(sendResponse, () => sendResponse());
  return true;
});

browser.tabs.onRemoved.addListener((tabId) => {
  ready.then(() => {
    tabState.delete(tabId);
    return persist();
  });
});

browser.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status !== "complete") return;
  ready.then(() => {
    if (!tabState.has(tabId)) return;
    const state = getState(tabId);
    broadcast(tabId, state);
    syncBrowserMute(tabId, state);
    updateBadge(tabId, state);
  });
});

browser.commands.onCommand.addListener(async (command) => {
  await ready;
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  const state = await resolveState(tab.id);

  if (command === "toggle-mute") {
    await setState(tab.id, { muted: !state.muted });
    return;
  }
  if (command === "volume-down") {
    await setState(tab.id, {
      volume: clamp01(+(state.volume - 0.05).toFixed(2)),
      muted: false,
    });
    return;
  }
  if (command === "volume-up") {
    await setState(tab.id, {
      volume: clamp01(+(state.volume + 0.05).toFixed(2)),
      muted: false,
    });
  }
});
