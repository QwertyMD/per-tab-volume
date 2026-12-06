const browser = globalThis.browser ?? globalThis.chrome;

const tabsEl = document.getElementById("tabs");
const emptyEl = document.getElementById("empty");
const template = document.getElementById("row-template");

const STEP = 0.05;
const FALLBACK_ICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#353535"/><path fill="#c6c6c6" d="M3 6.5v3h2.2L8 12V4L5.2 6.5H3zm6.2 1.5c0-.9-.5-1.6-1.2-2v4c.7-.4 1.2-1.1 1.2-2z"/></svg>'
  );

/** @type {Map<number, { el: HTMLElement, state: object, interacting: boolean }>} */
const rows = new Map();

const clamp01 = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
};

const roundStep = (value) => clamp01(Math.round(value * 20) / 20);

const push = async (tabId, volume, muted) => {
  await browser.runtime.sendMessage({
    type: "tab-volume:update",
    tabId,
    volume,
    muted,
  });
};

const paintRow = (row, state) => {
  const percent = Math.round(state.volume * 100);
  const slider = row.querySelector(".slider");
  const pct = row.querySelector(".pct");
  const muteBtn = row.querySelector(".mute-btn");
  const speaker = row.querySelector(".icon-speaker");
  const mutedIcon = row.querySelector(".icon-muted");

  if (document.activeElement !== slider) {
    slider.value = String(percent);
  }
  slider.style.setProperty("--fill", `${percent}%`);
  slider.setAttribute("aria-valuenow", String(percent));
  pct.textContent = state.muted ? "Mute" : `${percent}%`;
  muteBtn.setAttribute("aria-pressed", String(state.muted));
  muteBtn.title = state.muted ? "Unmute tab" : "Mute tab";
  speaker.classList.toggle("hidden", state.muted);
  mutedIcon.classList.toggle("hidden", !state.muted);
  row.classList.toggle("is-muted", state.muted);
};

const syncMeta = (el, entry) => {
  const title = el.querySelector(".row-title");
  const favicon = el.querySelector(".favicon");
  const label = entry.title || entry.url || `Tab ${entry.tabId}`;
  if (title.textContent !== label) {
    title.textContent = label;
    title.title = label;
  }
  const nextIcon = entry.favIconUrl || FALLBACK_ICON;
  if (favicon.dataset.src !== nextIcon) {
    favicon.dataset.src = nextIcon;
    favicon.src = nextIcon;
  }
};

const createRow = (entry) => {
  const el = template.content.firstElementChild.cloneNode(true);
  const record = {
    el,
    interacting: false,
    state: {
      tabId: entry.tabId,
      volume: clamp01(entry.volume),
      muted: Boolean(entry.muted),
    },
  };

  const slider = el.querySelector(".slider");
  const muteBtn = el.querySelector(".mute-btn");
  const minusBtn = el.querySelector(".minus");
  const plusBtn = el.querySelector(".plus");
  const favicon = el.querySelector(".favicon");

  favicon.addEventListener("error", () => {
    favicon.src = FALLBACK_ICON;
    favicon.dataset.src = FALLBACK_ICON;
  });

  syncMeta(el, entry);
  paintRow(el, record.state);

  const apply = (volume, muted) => {
    record.state.volume = roundStep(volume);
    record.state.muted = Boolean(muted);
    if (record.state.volume > 0 && muted !== true) record.state.muted = false;
    paintRow(el, record.state);
    return push(record.state.tabId, record.state.volume, record.state.muted);
  };

  const setInteracting = (value) => {
    record.interacting = value;
  };

  slider.addEventListener("pointerdown", () => setInteracting(true));
  slider.addEventListener("pointerup", () => setInteracting(false));
  slider.addEventListener("pointercancel", () => setInteracting(false));
  slider.addEventListener("blur", () => setInteracting(false));
  slider.addEventListener("input", () => {
    apply(Number(slider.value) / 100, false);
  });

  muteBtn.addEventListener("click", () => {
    apply(record.state.volume, !record.state.muted);
  });

  minusBtn.addEventListener("click", () => {
    apply(record.state.volume - STEP, false);
  });

  plusBtn.addEventListener("click", () => {
    apply(record.state.volume + STEP, false);
  });

  return record;
};

const refresh = async () => {
  let entries;
  try {
    entries = await browser.runtime.sendMessage({ type: "tab-volume:list" });
  } catch {
    emptyEl.textContent = "Unable to load tabs";
    emptyEl.classList.remove("hidden");
    return;
  }

  if (!Array.isArray(entries)) entries = [];
  const seen = new Set();

  for (const entry of entries) {
    seen.add(entry.tabId);
    let record = rows.get(entry.tabId);
    if (!record) {
      record = createRow(entry);
      rows.set(entry.tabId, record);
      tabsEl.appendChild(record.el);
      continue;
    }

    syncMeta(record.el, entry);
    if (!record.interacting) {
      record.state.volume = clamp01(entry.volume);
      record.state.muted = Boolean(entry.muted);
      paintRow(record.el, record.state);
    }
  }

  for (const [tabId, record] of rows) {
    if (seen.has(tabId)) continue;
    record.el.remove();
    rows.delete(tabId);
  }

  emptyEl.classList.toggle("hidden", rows.size > 0);
  if (rows.size === 0) emptyEl.textContent = "No audio tabs";
};

const scheduleRefresh = (() => {
  let timer = 0;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      refresh().catch(() => {});
    }, 80);
  };
})();

browser.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (
    "audible" in changeInfo ||
    "mutedInfo" in changeInfo ||
    "title" in changeInfo ||
    "favIconUrl" in changeInfo ||
    "status" in changeInfo
  ) {
    scheduleRefresh();
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  const record = rows.get(tabId);
  if (record) {
    record.el.remove();
    rows.delete(tabId);
  }
  emptyEl.classList.toggle("hidden", rows.size > 0);
  if (rows.size === 0) emptyEl.textContent = "No audio tabs";
  scheduleRefresh();
});

browser.runtime.onMessage.addListener((message) => {
  if (message?.type === "tab-volume:changed") scheduleRefresh();
});

refresh().catch(() => {
  emptyEl.textContent = "Unable to load tabs";
  emptyEl.classList.remove("hidden");
});
