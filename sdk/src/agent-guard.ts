export interface AgentSelfIdInput {
  token?: string;
  agentId?: string;
  operator?: string;
  purpose?: string;
}

export interface AgentSelfIdPayload {
  token: string | null;
  agent_id: string | null;
  operator: string | null;
  purpose: string | null;
}

export interface TelemetrySignals {
  pointer_entropy: number;
  pointer_events: number;
  scroll_entropy: number;
  scroll_events: number;
  keypress_cadence: boolean;
  webdriver: boolean;
  cdp_artifacts: boolean;
  headless_ua: boolean;
  webgl_renderer: string;
  software_gl: boolean;
  languages_count: number;
  plugins_count: number;
  hw_concurrency: number;
  screen_match: boolean;
  dom_hydration_ms: number;
}

export interface TelemetryPayload {
  site_id: string;
  session_id: string;
  device_fp: string;
  ts: number;
  path: string;
  signals: TelemetrySignals;
  self_id: AgentSelfIdPayload | null;
}

export type TelemetryListener = (signals: TelemetrySignals, payload: TelemetryPayload) => void;

export interface AgentGuardAPI {
  identify: (info: AgentSelfIdInput) => void;
  getSignals: () => TelemetrySignals;
  getSessionId: () => string;
  getDeviceFp: () => string;
  flush: () => boolean;
  onUpdate: (cb: TelemetryListener) => () => void;
}

declare global {
  interface Window {
    __agentGuard?: AgentGuardAPI;
  }
}

(function (): void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || window.__agentGuard) return;

  const w = window as Window & Record<string, unknown>;
  const d = document;
  const n = navigator;
  const s = typeof screen !== 'undefined' ? screen : ({ width: 0, height: 0, availWidth: 0, availHeight: 0, colorDepth: 24 } as Screen);

  const el =
    (d.currentScript as HTMLScriptElement | null) ||
    (d.querySelector('script[data-site-id],script[src*="agent-guard"],script[src*="agendetect"]') as HTMLScriptElement | null);

  const siteId: string = el?.dataset?.siteId || location.hostname || 'unknown';
  const endpoint: string = el?.dataset?.endpoint || '/_ag/telemetry';

  const hash48 = (str: string): string => {
    let a = 0x811c9dc5;
    let b = 0x9e3779b9;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193);
      b = Math.imul(b ^ (c + ((i & 0xff) << 3)), 0x85ebca6b);
    }
    a = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
    a ^= a >>> 13;
    b = Math.imul(b ^ (b >>> 16), 0xc2b2ae35);
    b ^= b >>> 16;
    return (a >>> 0).toString(16).padStart(8, '0') + ((b >>> 0) & 0xffff).toString(16).padStart(4, '0');
  };

  const getCookie = (k: string): string | null => {
    try {
      for (const part of (d.cookie || '').split(';')) {
        const kv = part.trim();
        if (kv.startsWith(k + '=')) return decodeURIComponent(kv.slice(k.length + 1));
      }
    } catch {}
    return null;
  };

  const setCookie = (k: string, v: string): void => {
    try {
      d.cookie = `${k}=${encodeURIComponent(v)}; Path=/; Max-Age=1800; SameSite=Lax`;
    } catch {}
  };

  const initSid = (): string => {
    const re = /^ses_[0-9a-f]{12}$/;
    let sid = getCookie('_ag_sid');
    if (sid && re.test(sid)) {
      try { sessionStorage.setItem('_ag_sid', sid); } catch {}
      return sid;
    }
    try {
      sid = sessionStorage.getItem('_ag_sid');
      if (sid && re.test(sid)) {
        setCookie('_ag_sid', sid);
        return sid;
      }
    } catch {}
    const buf = new Uint8Array(6);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(buf);
    else for (let i = 0; i < 6; i++) buf[i] = (Math.random() * 256) | 0;
    let hex = '';
    for (let i = 0; i < 6; i++) hex += buf[i].toString(16).padStart(2, '0');
    sid = 'ses_' + hex;
    setCookie('_ag_sid', sid);
    try { sessionStorage.setItem('_ag_sid', sid); } catch {}
    return sid;
  };

  let renderer = 'unavailable';
  let vendor = 'unavailable';
  let canvasSig = 'none';
  try {
    const c = d.createElement('canvas');
    c.width = 64;
    c.height = 16;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#14324a';
      ctx.fillRect(2, 2, 28, 12);
      ctx.fillStyle = '#2ec4b6';
      ctx.font = '11px sans-serif';
      ctx.fillText('AgD-1', 4, 12);
      ctx.beginPath();
      ctx.arc(48, 8, 5, 0, 4.71);
      ctx.stroke();
      canvasSig = c.toDataURL();
    }
  } catch {}
  try {
    const c = d.createElement('canvas');
    const gl = (c.getContext('webgl') || c.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        vendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || '');
        renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      }
      if (!renderer || renderer === 'unavailable') renderer = String(gl.getParameter(gl.RENDERER) || 'unavailable');
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {}
  renderer = renderer || 'unavailable';

  const detectCdp = (): boolean => {
    const keys = [
      '__playwright', '__pwInitScripts', '__playwright__binding__', '_phantom', 'callPhantom',
      '__nightmare', 'domAutomation', 'domAutomationController', '_selenium',
      '__webdriver_evaluate', '__selenium_evaluate', '__webdriver_script_function',
      '__webdriver_unwrapped', '__driver_evaluate'
    ];
    for (const k of keys) if (k in w || k in (d as unknown as Record<string, unknown>)) return true;
    const re = /^(?:\$?cdc_|__webdriver|__selenium|__playwright|\$chrome_asyncScriptInfo)/;
    try {
      for (const k of Object.getOwnPropertyNames(w)) if (re.test(k)) return true;
      for (const k of Object.getOwnPropertyNames(d)) if (re.test(k)) return true;
    } catch {}
    return false;
  };

  let hydrationMs = 0;
  try {
    const navEntry = performance?.getEntriesByType?.('navigation')?.[0] as PerformanceNavigationTiming | undefined;
    hydrationMs = navEntry && navEntry.domInteractive > 0
      ? Math.max(1, Math.round(navEntry.domInteractive))
      : Math.max(1, Math.round(performance.now()));
  } catch {}

  const sid = initSid();
  const langsCount = Array.isArray(n.languages) ? n.languages.length : n.language ? 1 : 0;
  const pluginsCount = n.plugins ? n.plugins.length : 0;
  const hw = n.hardwareConcurrency || 0;
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}

  const fp = 'dev_' + hash48([
    vendor, renderer, hash48(canvasSig), s.width, s.height, s.colorDepth || 24,
    w.devicePixelRatio || 1, hw, (n as unknown as Record<string, unknown>).deviceMemory || 0,
    n.maxTouchPoints || 0, n.platform || '', tz,
    Array.isArray(n.languages) ? n.languages.join(',') : n.language || ''
  ].join('|'));

  const webdriver = Boolean(n.webdriver);
  const cdp = detectCdp();
  const headlessUa = /HeadlessChrome|PhantomJS|SlimerJS|Playwright|Puppeteer|jsdom/i.test(n.userAgent || '');
  const softwareGl = /SwiftShader|llvmpipe|Mesa OffScreen|Software Rasterizer|Basic Render Driver/i.test(renderer);

  if (!webdriver && !cdp) setCookie('_ag_clearance', `${sid}.${fp}`);

  const binOf = (v: number, cuts: number[]): number => {
    let i = 0;
    while (i < cuts.length && v > cuts[i]) i++;
    return i;
  };
  const ANGLE_CUTS = [-0.45, -0.15, -0.04, -0.008, 0.008, 0.04, 0.15, 0.45];
  const SPEED_CUTS = [0.2, 0.6, 1.4, 3.0];
  const DT_CUTS = [14, 28, 80];
  const DY_CUTS = [12, 45, 140];

  const entropyOf = (ring: number[]): number => {
    const len = ring.length;
    if (len < 2) return 0;
    const m = new Map<number, number>();
    for (let i = 0; i < len; i++) m.set(ring[i], (m.get(ring[i]) || 0) + 1);
    let h = 0;
    m.forEach((cnt) => {
      const p = cnt / len;
      h -= p * Math.log2(p);
    });
    return Math.round(h * 100) / 100;
  };

  let pEvents = 0, pEntropy = 0, px = 0, py = 0, pt = 0;
  let lastAng: number | null = null;
  const pRing: number[] = [];

  let sEvents = 0, sEntropy = 0, sy = w.scrollY || w.pageYOffset || 0, st = 0;
  const sRing: number[] = [];

  let keyCadence = false, kt = 0;
  const kRing: number[] = [];

  let selfId: AgentSelfIdPayload | null = null;
  let interacted = false;
  let lastFlush = 0;
  const subs = new Set<TelemetryListener>();
  const now = (): number => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

  const getSignals = (): TelemetrySignals => {
    const ow = w.outerWidth, oh = w.outerHeight, iw = w.innerWidth, ih = w.innerHeight;
    const screenOk =
      ow > 0 && oh > 0 && s.width > 0 && s.height > 0 && iw > 0 && ih > 0 &&
      s.availWidth <= s.width && s.availHeight <= s.height && iw <= s.width * 2 && ih <= s.height * 2;
    return {
      pointer_entropy: pEntropy,
      pointer_events: pEvents,
      scroll_entropy: sEntropy,
      scroll_events: sEvents,
      keypress_cadence: keyCadence,
      webdriver,
      cdp_artifacts: cdp,
      headless_ua: headlessUa,
      webgl_renderer: renderer,
      software_gl: softwareGl,
      languages_count: langsCount,
      plugins_count: pluginsCount,
      hw_concurrency: hw,
      screen_match: screenOk,
      dom_hydration_ms: hydrationMs
    };
  };

  const payload = (): TelemetryPayload => ({
    site_id: siteId,
    session_id: sid,
    device_fp: fp,
    ts: Date.now(),
    path: location.pathname + location.search,
    signals: getSignals(),
    self_id: selfId
  });

  const emit = (): void => {
    if (!subs.size) return;
    const p = payload();
    subs.forEach((cb) => {
      try { cb(p.signals, p); } catch {}
    });
  };

  const flush = (): boolean => {
    lastFlush = Date.now();
    const body = JSON.stringify(payload());
    try {
      if (typeof n.sendBeacon === 'function') {
        const b = typeof Blob !== 'undefined' ? new Blob([body], { type: 'application/json' }) : body;
        if (n.sendBeacon(endpoint, b)) return true;
      }
    } catch {}
    try {
      if (typeof fetch === 'function') {
        fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
        return true;
      }
    } catch {}
    return false;
  };

  const checkFlush = (): void => {
    if (!interacted && (pEvents >= 12 || sEvents >= 5)) {
      interacted = true;
      flush();
    } else if (interacted && Date.now() - lastFlush > 15000) {
      flush();
    }
  };

  w.addEventListener('pointermove', (ev: PointerEvent) => {
    const t = ev.timeStamp > 0 ? ev.timeStamp : now();
    const x = ev.clientX, y = ev.clientY;
    if (!pEvents) {
      pEvents = 1; px = x; py = y; pt = t;
      emit();
      return;
    }
    const dt = t - pt, dx = x - px, dy = y - py, dist = Math.hypot(dx, dy);
    if (dt < 6 && dist < 1.5) return;
    pEvents++;
    const v = dist / (dt > 0.5 ? dt : 0.5);
    const ang = Math.atan2(dy, dx);
    if (lastAng !== null && dist > 0) {
      let da = ang - lastAng;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      pRing.push(binOf(da, ANGLE_CUTS) * 5 + binOf(v, SPEED_CUTS));
      if (pRing.length > 64) pRing.shift();
      pEntropy = entropyOf(pRing);
    }
    if (dist > 0) lastAng = ang;
    px = x; py = y; pt = t;
    emit();
    checkFlush();
  }, { passive: true });

  w.addEventListener('scroll', () => {
    const t = now();
    const y = w.scrollY || w.pageYOffset || 0;
    const dy = Math.abs(y - sy);
    sEvents++;
    if (st > 0) {
      sRing.push(binOf(Math.max(1, t - st), DT_CUTS) * 4 + binOf(dy, DY_CUTS));
      if (sRing.length > 48) sRing.shift();
      sEntropy = entropyOf(sRing);
    }
    sy = y; st = t;
    emit();
    checkFlush();
  }, { passive: true });

  w.addEventListener('keydown', () => {
    const t = now();
    if (kt > 0) {
      const dt = t - kt;
      if (dt > 5 && dt < 2500) {
        kRing.push(dt);
        if (kRing.length > 16) kRing.shift();
        if (kRing.length >= 3) {
          let sum = 0;
          for (const v of kRing) sum += v;
          const mean = sum / kRing.length;
          let sq = 0;
          for (const v of kRing) sq += (v - mean) * (v - mean);
          keyCadence = mean > 25 && Math.sqrt(sq / kRing.length) > 10;
          emit();
        }
      }
    }
    kt = t;
  }, { passive: true });

  d.addEventListener('visibilitychange', () => {
    if (d.visibilityState === 'hidden') flush();
  });

  setTimeout(flush, 600);

  window.__agentGuard = {
    identify(info: AgentSelfIdInput): void {
      if (!info || typeof info !== 'object') return;
      selfId = {
        token: info.token || null,
        agent_id: info.agentId || null,
        operator: info.operator || null,
        purpose: info.purpose || null
      };
      emit();
      flush();
    },
    getSignals,
    getSessionId: () => sid,
    getDeviceFp: () => fp,
    flush,
    onUpdate(cb: TelemetryListener): () => void {
      if (typeof cb === 'function') subs.add(cb);
      return () => { subs.delete(cb); };
    }
  };
})();
