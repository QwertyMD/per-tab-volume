const tabsEl = document.getElementById("tabs");
const emptyEl = document.getElementById("empty");
const template = document.getElementById("row-template");

const STEP = 0.05;
const FALLBACK_ICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#353535"/><path fill="#c6c6c6" d="M3 6.5v3h2.2L8 12V4L5.2 6.5H3zm6.2 1.5c0-.9-.5-1.6-1.2-2v4c.7-.4 1.2-1.1 1.2-2z"/></svg>'
  );

const clamp01 = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
};

const roundStep = (value) => clamp01(Math.round(value * 100) / 100);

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

  slider.value = String(percent);
  slider.style.setProperty("--fill", `${percent}%`);
  slider.setAttribute("aria-valuenow", String(percent));
  pct.textContent = state.muted ? "Mute" : `${percent}%`;
  muteBtn.setAttribute("aria-pressed", String(state.muted));
  muteBtn.title = state.muted ? "Unmute tab" : "Mute tab";
  speaker.classList.toggle("hidden", state.muted);
  mutedIcon.classList.toggle("hidden", !state.muted);
  row.classList.toggle("is-muted", state.muted);
  row.classList.toggle("is-active", Boolean(state.active));
};

const bindRow = (row, initial) => {
  const state = {
    tabId: initial.tabId,
    volume: clamp01(initial.volume),
    muted: Boolean(initial.muted),
    active: Boolean(initial.active),
  };

  const title = row.querySelector(".row-title");
  const favicon = row.querySelector(".favicon");
  const slider = row.querySelector(".slider");
  const muteBtn = row.querySelector(".mute-btn");
  const minusBtn = row.querySelector(".minus");
  const plusBtn = row.querySelector(".plus");

  title.textContent = initial.title || initial.url || `Tab ${initial.tabId}`;
  title.title = title.textContent;
  favicon.src = initial.favIconUrl || FALLBACK_ICON;
  favicon.addEventListener("error", () => {
    favicon.src = FALLBACK_ICON;
  }, { once: true });

  paintRow(row, state);

  const apply = (volume, muted) => {
    state.volume = roundStep(volume);
    state.muted = Boolean(muted);
    if (state.volume > 0 && muted !== true) state.muted = false;
    paintRow(row, state);
    return push(state.tabId, state.volume, state.muted);
  };

  slider.addEventListener("input", () => {
    apply(Number(slider.value) / 100, false);
  });

  muteBtn.addEventListener("click", () => {
    apply(state.volume, !state.muted);
  });

  minusBtn.addEventListener("click", () => {
    apply(state.volume - STEP, false);
  });

  plusBtn.addEventListener("click", () => {
    apply(state.volume + STEP, false);
  });

  return row;
};

const render = (entries) => {
  tabsEl.replaceChildren();
  if (!entries.length) {
    emptyEl.classList.remove("hidden");
    return;
  }
  emptyEl.classList.add("hidden");
  const frag = document.createDocumentFragment();
  for (const entry of entries) {
    const row = template.content.firstElementChild.cloneNode(true);
    frag.appendChild(bindRow(row, entry));
  }
  tabsEl.appendChild(frag);
};

browser.runtime
  .sendMessage({ type: "tab-volume:list" })
  .then((entries) => {
    render(Array.isArray(entries) ? entries : []);
  })
  .catch(() => {
    emptyEl.textContent = "Unable to load tabs";
    emptyEl.classList.remove("hidden");
  });
