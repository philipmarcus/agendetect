package server

import (
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"strings"

	"agendetect/edge/internal/model"
)

const selfIDDocLink = "https://agendetect.com/docs#self-id"
const agentPolicyLinkHeader = `<https://agendetect.com/docs#self-id>; rel="agent-policy"`

func wantsJSON(r *http.Request) bool {
	if r == nil {
		return false
	}
	if r.URL != nil && strings.HasPrefix(r.URL.Path, "/api/") {
		return true
	}
	accept := strings.ToLower(r.Header.Get("Accept"))
	if strings.Contains(accept, "application/json") && !strings.Contains(accept, "text/html") {
		return true
	}
	return false
}

func serveBlockResponse(w http.ResponseWriter, r *http.Request, d model.Decision) {
	w.Header().Set("Link", agentPolicyLinkHeader)
	w.Header().Set("Cache-Control", "no-store")

	if wantsJSON(r) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":             false,
			"error":          "access_denied_by_agendetect_policy",
			"request_id":     d.RequestID,
			"session_id":     d.SessionID,
			"classification": d.Classification,
			"risk_score":     d.RiskScore,
			"action":         d.Action,
			"reasons":        d.Reasons,
			"self_id_docs":   selfIDDocLink,
			"message":        "Automated or unverified agent traffic blocked. Authenticate via RFC 9421 Ed25519 Agent-Identity headers for predictable access.",
		})
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusForbidden)
	reqID := html.EscapeString(d.RequestID)
	sesID := html.EscapeString(d.SessionID)
	cls := html.EscapeString(d.Classification)
	scoreStr := fmt.Sprintf("%.2f", d.RiskScore)

	_, _ = fmt.Fprintf(w, `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Access Restricted — AgenDetect Edge Gate</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: radial-gradient(circle at 50%% 0%%, #161b2e 0%%, #090b12 70%%);
      color: #e6edf3; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      padding: 24px;
    }
    .card {
      max-width: 560px; width: 100%%; background: rgba(17, 22, 37, 0.92);
      border: 1px solid rgba(248, 81, 73, 0.35); border-radius: 16px; padding: 32px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
    }
    .badge {
      display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600;
      letter-spacing: 0.06em; text-transform: uppercase; color: #ff7b72;
      background: rgba(248, 81, 73, 0.12); border: 1px solid rgba(248, 81, 73, 0.28);
      padding: 5px 12px; border-radius: 999px; margin-bottom: 18px;
    }
    h1 { font-size: 22px; font-weight: 650; margin-bottom: 12px; color: #f0f6fc; }
    p { font-size: 14px; line-height: 1.6; color: #9ca7b8; margin-bottom: 18px; }
    .meta {
      background: #0b0e17; border: 1px solid #21283b; border-radius: 10px;
      padding: 14px 16px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px; color: #c9d1d9; margin-bottom: 20px; display: grid; gap: 6px;
    }
    .meta span { color: #7d8590; }
    .cta {
      display: inline-block; text-decoration: none; font-size: 13px; font-weight: 600;
      color: #58a6ff; background: rgba(56, 139, 253, 0.12); border: 1px solid rgba(56, 139, 253, 0.35);
      padding: 10px 16px; border-radius: 8px; transition: background 0.15s ease;
    }
    .cta:hover { background: rgba(56, 139, 253, 0.22); }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">HTTP 403 &bull; Policy Block</div>
    <h1>Automated Traffic Restricted</h1>
    <p>This request matched high-risk unverified automation signals. Legitimate AI agents and crawlers are welcome when cryptographically self-identifying with RFC 9421 / Ed25519 headers.</p>
    <div class="meta">
      <div><span>request_id:</span> %s</div>
      <div><span>session_id:</span> %s</div>
      <div><span>classification:</span> %s (score %s)</div>
    </div>
    <a class="cta" href="%s">Read RFC 9421 Agent Self-Identification Spec &rarr;</a>
  </main>
</body>
</html>`, reqID, sesID, cls, scoreStr, selfIDDocLink)
}

func serveHardThrottle429(w http.ResponseWriter, r *http.Request, d model.Decision) {
	w.Header().Set("Retry-After", "5")
	w.Header().Set("Link", agentPolicyLinkHeader)
	w.Header().Set("Cache-Control", "no-store")

	if wantsJSON(r) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusTooManyRequests)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":               false,
			"error":            "rate_limit_exceeded",
			"request_id":       d.RequestID,
			"session_id":       d.SessionID,
			"classification":   d.Classification,
			"risk_score":       d.RiskScore,
			"action":           d.Action,
			"retry_after_sec":  5,
			"self_id_docs":     selfIDDocLink,
		})
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusTooManyRequests)
	_, _ = fmt.Fprintf(w, `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>429 Too Many Requests — AgenDetect</title>
<style>body{background:#090b12;color:#e6edf3;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.box{max-width:480px;padding:28px;background:#111625;border:1px solid #3b2e14;border-radius:14px}
a{color:#58a6ff}</style></head>
<body><div class="box"><h2>429 Too Many Requests</h2>
<p>Request rate exceeded policy limits (request <code>%s</code>). Retry after 5 seconds or register an Ed25519 self-identifying agent key at <a href="%s">%s</a>.</p></div></body></html>`,
		html.EscapeString(d.RequestID), selfIDDocLink, selfIDDocLink)
}

// serveChallengeResponse renders a sleek dark-mode HTML+JS environment handshake (NO CAPTCHA!)
// that runs /_ag/agent-guard.js, sets the HMAC-signed _ag_clearance cookie, and reloads cleanly.
func serveChallengeResponse(w http.ResponseWriter, d model.Decision, clearanceToken string) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	w.Header().Set("Link", agentPolicyLinkHeader)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)

	reqID := html.EscapeString(d.RequestID)
	sesID := html.EscapeString(d.SessionID)
	tokJSON, _ := json.Marshal(clearanceToken)
	sidJSON, _ := json.Marshal(d.SessionID)

	_, _ = fmt.Fprintf(w, `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Verifying Browser Environment — AgenDetect</title>
  <script src="/_ag/agent-guard.js" async></script>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: radial-gradient(circle at 50%% 0%%, #131c31 0%%, #080a10 75%%);
      color: #e6edf3; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
      padding: 24px;
    }
    .panel {
      max-width: 480px; width: 100%%; background: rgba(16, 22, 36, 0.94);
      border: 1px solid rgba(88, 166, 255, 0.28); border-radius: 16px; padding: 32px;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55); text-align: center;
    }
    .spinner {
      width: 38px; height: 38px; margin: 0 auto 18px;
      border: 3px solid rgba(88, 166, 255, 0.18); border-top-color: #58a6ff;
      border-radius: 50%%; animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    h1 { font-size: 19px; font-weight: 650; margin-bottom: 10px; color: #f0f6fc; }
    p { font-size: 13.5px; line-height: 1.55; color: #9ca7b8; margin-bottom: 18px; }
    .bar { height: 4px; width: 100%%; background: #182033; border-radius: 4px; overflow: hidden; margin-bottom: 18px; }
    .fill { height: 100%%; width: 25%%; background: linear-gradient(90deg, #388bfd, #58a6ff); transition: width 0.28s ease; }
    .foot { font-size: 11.5px; color: #6e7681; font-family: ui-monospace, SFMono-Regular, monospace; }
    .foot a { color: #58a6ff; text-decoration: none; }
  </style>
</head>
<body>
  <main class="panel">
    <div class="spinner" id="sp"></div>
    <h1 id="title">Establishing Browser Handshake</h1>
    <p id="desc">Performing zero-CAPTCHA client telemetry verification via AgenDetect Edge Gate&hellip;</p>
    <div class="bar"><div class="fill" id="bar"></div></div>
    <div class="foot">req: %s &bull; ses: %s &bull; <a href="%s">Agent RFC 9421 Docs</a></div>
  </main>
  <script>
  (function(){
    var token = %s;
    var sid = %s;
    var bar = document.getElementById('bar');
    document.cookie = '_ag_sid=' + encodeURIComponent(sid) + '; Path=/; Max-Age=86400; SameSite=Lax';
    if (bar) bar.style.width = '65%%';

    var nav = window.navigator || {};
    var isAutomated = Boolean(nav.webdriver) || /HeadlessChrome|PhantomJS/i.test(nav.userAgent || '');

    function finish() {
      if (!isAutomated) {
        document.cookie = '_ag_clearance=' + encodeURIComponent(token) + '; Path=/; Max-Age=1800; SameSite=Lax';
      }
      if (window.__agentGuard && typeof window.__agentGuard.flush === 'function') {
        try { window.__agentGuard.flush(); } catch (e) {}
      }
      if (bar) bar.style.width = '100%%';
      setTimeout(function() { window.location.reload(); }, 120);
    }

    setTimeout(finish, 240);
  })();
  </script>
</body>
</html>`, reqID, sesID, selfIDDocLink, string(tokJSON), string(sidJSON))
}
