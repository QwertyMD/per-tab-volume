const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = __dirname;
const background = fs.readFileSync(path.join(root, "scripts/background.js"), "utf8");
const content = fs.readFileSync(path.join(root, "scripts/content.js"), "utf8");

function event() {
  return { addListener(listener) { this.listener = listener; } };
}

function startBackground(apiName, store) {
  const messages = [];
  const tab = { id: 7, audible: true, mutedInfo: { muted: false }, title: "Test" };
  const action = {
    setBadgeText() {},
    setBadgeBackgroundColor() {},
    setTitle() {},
  };
  const api = {
    storage: { session: {
      async get() { return structuredClone(store); },
      async set(value) { Object.assign(store, structuredClone(value)); },
    } },
    runtime: { onMessage: event(), async sendMessage(message) { messages.push(message); } },
    tabs: {
      onRemoved: event(),
      onUpdated: event(),
      async get() { return tab; },
      async query() { return [tab]; },
      async update(_id, changes) { tab.mutedInfo.muted = changes.muted; },
      async sendMessage(_id, message) {
        messages.push(message);
        if (message.type === "tab-volume:query") return { volume: 1, muted: false };
        return { ok: true };
      },
    },
    webNavigation: { async getAllFrames() { return [{ frameId: 0 }, { frameId: 2 }]; } },
    commands: { onCommand: event() },
    [apiName === "chrome" ? "action" : "browserAction"]: action,
  };
  vm.runInNewContext(background, { [apiName]: api });
  const request = (message, sender = {}) => new Promise((resolve) => {
    assert.equal(api.runtime.onMessage.listener(message, sender, resolve), true);
  });
  return { api, request, messages, tab };
}

for (const apiName of ["browser", "chrome"]) {
  test(`${apiName}: update, list and restore session state`, async () => {
    const store = {};
    const first = startBackground(apiName, store);
    const updated = await first.request({ type: "tab-volume:update", tabId: 7, volume: 0.4, muted: true });
    assert.equal(updated.volume, 0.4);
    assert.equal(updated.muted, true);
    assert.equal(first.tab.mutedInfo.muted, true);
    assert.equal(first.messages.filter((m) => m.type === "tab-volume:set").length, 2);
    const entries = await first.request({ type: "tab-volume:list" });
    assert.equal(entries[0].volume, 0.4);
    assert.equal(entries[0].muted, true);

    const restarted = startBackground(apiName, store);
    const restored = await restarted.request({ type: "tab-volume:get" }, { tab: { id: 7 } });
    assert.equal(restored.volume, 0.4);
    assert.equal(restored.muted, true);
    restarted.api.tabs.onRemoved.listener(7);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.tabVolumes["7"], undefined);
  });

  test(`${apiName}: content bridge responds using callbacks`, () => {
    const onMessage = event();
    const posted = [];
    const api = {
      runtime: {
        onMessage,
        getURL: (file) => file,
        async sendMessage() { return { volume: 1, muted: false }; },
      },
    };
    const window = { postMessage: (message) => posted.push(message), addEventListener() {} };
    const document = {
      documentElement: null,
      addEventListener() {},
    };
    vm.runInNewContext(content, {
      [apiName]: api, window, document, setTimeout() {},
    });
    let response;
    onMessage.listener({ type: "tab-volume:set", volume: 0.25, muted: false }, {}, (value) => { response = value; });
    assert.equal(response.ok, true);
    onMessage.listener({ type: "tab-volume:query" }, {}, (value) => { response = value; });
    assert.equal(response.volume, 0.25);
    assert.equal(posted.at(-1).volume, 0.25);
  });
}

test("shared Manifest V3 supports Firefox and Chromium", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json")));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, "scripts/background.js");
  assert.deepEqual(manifest.background.scripts, ["scripts/background.js"]);
  assert.ok(manifest.host_permissions.includes("<all_urls>"));
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.equal(manifest.minimum_chrome_version, "121");
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, "128.0");
});
