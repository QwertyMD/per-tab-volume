(() => {
  const API = "__TAB_VOLUME__";
  if (window[API]?.ok) return;

  const PAGE_MSG = "tab-volume:page";
  const PAGE_REPLY = "tab-volume:bridge";

  let volume = 1;
  let muted = false;

  const masters = new Set();
  const byContext = new WeakMap();
  const ours = new WeakSet();
  const mediaEls = new Set();
  const mediaTarget = new WeakMap();

  const nativeConnect = AudioNode.prototype.connect;
  const volumeDesc = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    "volume"
  );

  const level = () => {
    if (muted) return 0;
    const n = Number(volume);
    if (!Number.isFinite(n)) return 1;
    if (n < 0) return 0;
    if (n > 1) return 1;
    return n;
  };

  const offline = (ctx) => {
    if (!ctx) return true;
    try {
      return typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
    } catch {
      return false;
    }
  };

  const curveFor = (amount) => {
    const samples = 256;
    const curve = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      const x = (i / (samples - 1)) * 2 - 1;
      curve[i] = x * amount;
    }
    return curve;
  };

  const writeMaster = (master, value) => {
    try {
      master.curve = curveFor(value);
    } catch {
    }
  };

  const applyMasters = () => {
    const v = level();
    for (const master of masters) writeMaster(master, v);
  };

  const applyMedia = (el) => {
    try {
      const target = mediaTarget.get(el);
      const out = target == null ? level() : target * level();
      if (volumeDesc?.set) volumeDesc.set.call(el, out);
      else el.volume = out;
    } catch {
    }
  };

  const trackMedia = (el) => {
    if (!(el instanceof HTMLMediaElement)) return;
    mediaEls.add(el);
    if (!mediaTarget.has(el)) {
      try {
        mediaTarget.set(el, volumeDesc ? volumeDesc.get.call(el) : el.volume);
      } catch {
        mediaTarget.set(el, 1);
      }
    }
    applyMedia(el);
  };

  const scan = (root) => {
    if (!root?.querySelectorAll) return;
    try {
      root.querySelectorAll("audio, video").forEach(trackMedia);
    } catch {
    }
  };

  const connectNative = (source, dest, output, input) => {
    if (output === undefined) return nativeConnect.call(source, dest);
    if (input === undefined) return nativeConnect.call(source, dest, output);
    return nativeConnect.call(source, dest, output, input);
  };

  const masterFor = (ctx) => {
    if (!ctx || offline(ctx)) return null;
    let master = byContext.get(ctx);
    if (master) {
      writeMaster(master, level());
      return master;
    }
    try {
      master = ctx.createWaveShaper();
      master.oversample = "none";
      ours.add(master);
      writeMaster(master, level());
      connectNative(master, ctx.destination);
      byContext.set(ctx, master);
      masters.add(master);
    } catch {
      return null;
    }
    return master;
  };

  const patchNodeConnect = (node) => {
    if (!node || ours.has(node) || node.__tvPatched) return node;
    try {
      node.__tvPatched = true;
      node.connect = function (dest, output, input) {
        try {
          if (dest && this.context && !offline(this.context) && dest === this.context.destination) {
            const master = masterFor(this.context);
            if (master && this !== master) {
              return connectNative(this, master, output, input);
            }
          }
        } catch {
        }
        return connectNative(this, dest, output, input);
      };
    } catch {
    }
    return node;
  };

  AudioNode.prototype.connect = function (dest, output, input) {
    try {
      if (
        dest &&
        this.context &&
        !offline(this.context) &&
        !ours.has(this) &&
        dest === this.context.destination
      ) {
        const master = masterFor(this.context);
        if (master && this !== master) {
          return connectNative(this, master, output, input);
        }
      }
    } catch {
    }
    return connectNative(this, dest, output, input);
  };

  const wrapContextCtor = (Original) => {
    if (typeof Original !== "function") return Original;

    const Wrapped = function (...args) {
      const ctx = Reflect.construct(Original, args, new.target || Wrapped);
      if (offline(ctx)) return ctx;

      masterFor(ctx);

      for (const name of [
        "createBufferSource",
        "createGain",
        "createOscillator",
        "createMediaElementSource",
        "createMediaStreamSource",
        "createPanner",
        "createStereoPanner",
        "createBiquadFilter",
        "createDelay",
        "createDynamicsCompressor",
        "createScriptProcessor",
        "createChannelMerger",
        "createChannelSplitter",
        "createConstantSource",
        "createIIRFilter",
        "createWaveShaper",
      ]) {
        if (typeof ctx[name] !== "function") continue;
        const native = ctx[name].bind(ctx);
        ctx[name] = (...methodArgs) => patchNodeConnect(native(...methodArgs));
      }

      return ctx;
    };

    Wrapped.prototype = Original.prototype;
    Object.setPrototypeOf(Wrapped, Original);
    try {
      Object.defineProperty(Wrapped, "name", { value: Original.name });
    } catch {
    }
    return Wrapped;
  };

  window.AudioContext = wrapContextCtor(window.AudioContext);
  if (window.webkitAudioContext) {
    window.webkitAudioContext = wrapContextCtor(window.webkitAudioContext);
  }

  if (typeof window.Audio === "function") {
    const NativeAudio = window.Audio;
    const WrappedAudio = function (...args) {
      const el = Reflect.construct(NativeAudio, args, new.target || WrappedAudio);
      trackMedia(el);
      return el;
    };
    WrappedAudio.prototype = NativeAudio.prototype;
    Object.setPrototypeOf(WrappedAudio, NativeAudio);
    window.Audio = WrappedAudio;
  }

  if (volumeDesc?.get && volumeDesc?.set) {
    Object.defineProperty(HTMLMediaElement.prototype, "volume", {
      configurable: true,
      enumerable: volumeDesc.enumerable,
      get() {
        return volumeDesc.get.call(this);
      },
      set(v) {
        trackMedia(this);
        const target = Number(v);
        mediaTarget.set(this, Number.isFinite(target) ? (target < 0 ? 0 : target > 1 ? 1 : target) : 1);
        volumeDesc.set.call(this, mediaTarget.get(this) * level());
      },
    });
  }

  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    trackMedia(this);
    return nativePlay.apply(this, args);
  };

  const nativeCreateElement = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, options) {
    const el = nativeCreateElement.call(this, tag, options);
    if (typeof tag === "string") {
      const name = tag.toLowerCase();
      if (name === "audio" || name === "video") trackMedia(el);
    }
    return el;
  };

  const applyExternal = () => {
    try {
      if (window.Howler?.ctx) masterFor(window.Howler.ctx);
    } catch {
    }
    try {
      const web = window.WEBAudio || window.Module?.WEBAudio;
      if (web?.audioContext) masterFor(web.audioContext);
      if (web?.audioContextInstance) masterFor(web.audioContextInstance);
    } catch {
    }
  };

  const applyAll = () => {
    applyMasters();
    for (const el of mediaEls) applyMedia(el);
    scan(document);
    applyExternal();
  };

  const setState = (next, maybeMuted) => {
    let nextVolume = volume;
    let nextMuted = muted;

    if (typeof next === "number") {
      nextVolume = next;
      if (typeof maybeMuted === "boolean") nextMuted = maybeMuted;
    } else if (next && typeof next === "object") {
      if (typeof next.volume === "number" && Number.isFinite(next.volume)) {
        nextVolume = next.volume;
      }
      if (typeof next.muted === "boolean") nextMuted = next.muted;
    }

    nextVolume = Number(nextVolume);
    if (!Number.isFinite(nextVolume)) nextVolume = 1;
    if (nextVolume < 0) nextVolume = 0;
    if (nextVolume > 1) nextVolume = 1;
    if (nextVolume > 0 && nextMuted !== true) nextMuted = false;

    volume = nextVolume;
    muted = Boolean(nextMuted);
    applyAll();
    return { volume, muted };
  };

  if (document.documentElement) {
    scan(document);
    try {
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node instanceof HTMLMediaElement) trackMedia(node);
            else scan(node);
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch {
    }
  }

  const pump = () => {
    applyMasters();
    requestAnimationFrame(pump);
  };
  requestAnimationFrame(pump);
  setInterval(applyAll, 1000);

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.type !== PAGE_MSG) return;
    const state = setState(data);
    window.postMessage({ type: PAGE_REPLY, ...state, ok: true }, "*");
  });

  const api = {
    ok: true,
    set: setState,
    get: () => ({ volume, muted, level: level() }),
    apply: applyAll,
  };

  try {
    window[API] = api;
  } catch {
    try {
      Object.defineProperty(window, API, { configurable: true, value: api });
    } catch {
    }
  }

  window.postMessage({ type: PAGE_REPLY, ready: true, volume, muted }, "*");
})();
