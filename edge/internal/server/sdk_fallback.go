package server

import (
	"os"
	"sync"
	"time"
)

// fallbackAgentGuardJS is served at /_ag/agent-guard.js & /_ag/agendetect.js when SDK_BUNDLE_PATH
// has not been compiled yet, ensuring standalone /edge deployments still collect full telemetry.
const fallbackAgentGuardJS = `(function(){
  if (window.__agentGuardLoaded) return;
  window.__agentGuardLoaded = true;

  var startTs = performance.now ? performance.now() : Date.now();
  var deltas = [], scrollDeltas = [], ptrCount = 0, scrCount = 0, keyCount = 0;
  var lastX = null, lastY = null, lastSY = null, selfToken = null, sent = false;

  function readCookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function hexHash(str) {
    var h1 = 0xdeadbeef ^ str.length, h2 = 0x41c6ce57 ^ str.length;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return ((h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')).slice(0, 12);
  }

  function shannonEntropy(arr) {
    if (!arr || arr.length < 3) return 0;
    var bins = {}, n = arr.length;
    for (var i = 0; i < n; i++) {
      var b = Math.round(arr[i] / 4);
      bins[b] = (bins[b] || 0) + 1;
    }
    var ent = 0;
    for (var k in bins) {
      var p = bins[k] / n;
      ent -= p * Math.log2(p);
    }
    return Math.round(ent * 100) / 100;
  }

  function getWebGLInfo() {
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return { renderer: 'unavailable', software: false };
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      var r = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
      var sw = /swiftshader|llvmpipe|software|mesa offscreen/i.test(r);
      return { renderer: r || 'webgl_generic', software: sw };
    } catch (e) {
      return { renderer: 'error', software: false };
    }
  }

  function detectCDP() {
    try {
      return Boolean(window.cdc_adoQpoasnfa76pfcZLmcfl_Array || window.__playwright || window.__puppeteer_evaluation_script__ || document.$cdc_asdjflasutopfhvcZLmcfl_);
    } catch (e) {
      return false;
    }
  }

  window.addEventListener('pointermove', function(e) {
    ptrCount++;
    if (lastX !== null && deltas.length < 96) {
      var dx = e.clientX - lastX, dy = e.clientY - lastY;
      deltas.push(Math.sqrt(dx * dx + dy * dy) + (Math.atan2(dy, dx) * 10));
    }
    lastX = e.clientX; lastY = e.clientY;
  }, { passive: true });

  window.addEventListener('scroll', function() {
    scrCount++;
    var sy = window.scrollY || 0;
    if (lastSY !== null && scrollDeltas.length < 48) {
      scrollDeltas.push(Math.abs(sy - lastSY));
    }
    lastSY = sy;
  }, { passive: true });

  window.addEventListener('keydown', function() { keyCount++; }, { passive: true });

  function buildPayload() {
    var gl = getWebGLInfo();
    var nav = window.navigator || {};
    var scr = window.screen || {};
    var sid = readCookie('_ag_sid');
    if (!sid) {
      sid = 'ses_' + hexHash(Date.now() + ':' + Math.random());
      document.cookie = '_ag_sid=' + sid + '; Path=/; Max-Age=86400; SameSite=Lax';
    }
    var fpRaw = [gl.renderer, scr.width, scr.height, scr.colorDepth, nav.hardwareConcurrency || 0, (nav.languages || []).join(','), Intl.DateTimeFormat().resolvedOptions().timeZone || ''].join('|');
    return {
      site_id: window.location.hostname || 'demo.agendetect.com',
      session_id: sid,
      device_fp: 'dev_' + hexHash(fpRaw),
      ts: Date.now(),
      path: window.location.pathname || '/',
      signals: {
        pointer_entropy: shannonEntropy(deltas),
        pointer_events: ptrCount,
        scroll_entropy: shannonEntropy(scrollDeltas),
        scroll_events: scrCount,
        keypress_cadence: keyCount > 1,
        webdriver: Boolean(nav.webdriver),
        cdp_artifacts: detectCDP(),
        headless_ua: /HeadlessChrome|PhantomJS/i.test(nav.userAgent || ''),
        webgl_renderer: gl.renderer,
        software_gl: gl.software,
        languages_count: (nav.languages && nav.languages.length) || (nav.language ? 1 : 0),
        plugins_count: (nav.plugins && nav.plugins.length) || 0,
        hw_concurrency: nav.hardwareConcurrency || 0,
        screen_match: (scr.width > 0 && scr.height > 0 && window.innerWidth <= scr.width + 64),
        dom_hydration_ms: Math.max(1, Math.round((performance.now ? performance.now() : Date.now()) - startTs))
      },
      self_id: selfToken
    };
  }

  function flush() {
    var body = JSON.stringify(buildPayload());
    sent = true;
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([body], { type: 'application/json' });
        if (navigator.sendBeacon('/_ag/telemetry', blob)) return;
      }
    } catch (e) {}
    try {
      fetch('/_ag/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true, credentials: 'same-origin' }).catch(function(){});
    } catch (e) {}
  }

  window.__agentGuard = {
    identify: function(opts) {
      if (opts && opts.token) selfToken = opts.token;
      flush();
    },
    flush: flush,
    getPayload: buildPayload
  };

  setTimeout(flush, 900);
  document.addEventListener('visibilitychange', function() {
    if (document.visibilityState === 'hidden' && !sent) flush();
  });
})();
`

type sdkCache struct {
	mu        sync.RWMutex
	path      string
	content   []byte
	modTime   time.Time
	nextCheck int64
}

func newSDKCache(path string) *sdkCache {
	c := &sdkCache{
		path:    path,
		content: []byte(fallbackAgentGuardJS),
	}
	c.refresh(time.Now())
	return c
}

func (c *sdkCache) get() []byte {
	now := time.Now()
	c.mu.RLock()
	if now.UnixNano() < c.nextCheck {
		b := c.content
		c.mu.RUnlock()
		return b
	}
	c.mu.RUnlock()
	return c.refresh(now)
}

func (c *sdkCache) refresh(now time.Time) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()

	c.nextCheck = now.Add(3 * time.Second).UnixNano()
	if c.path == "" {
		return c.content
	}
	st, err := os.Stat(c.path)
	if err != nil || st.IsDir() {
		return c.content
	}
	if !st.ModTime().Equal(c.modTime) {
		if raw, err := os.ReadFile(c.path); err == nil && len(raw) > 0 {
			c.content = raw
			c.modTime = st.ModTime()
		}
	}
	return c.content
}
