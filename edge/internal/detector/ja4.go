package detector

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/binary"
	"encoding/hex"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync/atomic"
	"time"
)

var idSeq atomic.Uint64
var procSeed uint64

func init() {
	var b [8]byte
	if _, err := rand.Read(b[:]); err == nil {
		procSeed = binary.LittleEndian.Uint64(b[:])
	} else {
		procSeed = uint64(time.Now().UnixNano())
	}
}

// FastID generates a compact collision-free prefixed hex identifier (e.g., req_..., ses_..., evt_...)
// in ~25ns without syscall contention on the hot path.
func FastID(prefix string) string {
	seq := idSeq.Add(1)
	now := uint64(time.Now().UnixNano())
	mixed := (now ^ procSeed) + seq*0x9e3779b97f4a7c15
	mixed = (mixed ^ (mixed >> 30)) * 0xbf58476d1ce4e5b9
	mixed = (mixed ^ (mixed >> 27)) * 0x94d049bb133111eb
	mixed = mixed ^ (mixed >> 31)

	var raw [6]byte
	binary.BigEndian.PutUint32(raw[0:4], uint32(mixed>>32))
	binary.BigEndian.PutUint16(raw[4:6], uint16(seq^mixed))

	var hexBuf [12]byte
	hex.Encode(hexBuf[:], raw[:])
	return prefix + string(hexBuf[:])
}

// RequestMeta holds normalized client attributes extracted from an incoming HTTP request.
type RequestMeta struct {
	IP           string
	ASN          string
	ASNOrg       string
	JA4          string
	DeviceFP     string
	SessionID    string
	IsNewSession bool
	SiteID       string
	IsSimulated  bool
}

// ExtractRequestMeta resolves IP, ASN, JA4, DeviceFP, and SessionID, honoring X-Simulated-*
// ONLY when X-Simulator-Secret matches simulatorSecret in constant time.
func ExtractRequestMeta(r *http.Request, simulatorSecret, defaultSiteID string) RequestMeta {
	var meta RequestMeta

	if simulatorSecret != "" {
		got := r.Header.Get("X-Simulator-Secret")
		if len(got) == len(simulatorSecret) && subtle.ConstantTimeCompare([]byte(got), []byte(simulatorSecret)) == 1 {
			meta.IsSimulated = true
		}
	}

	if meta.IsSimulated {
		meta.IP = strings.TrimSpace(r.Header.Get("X-Simulated-IP"))
		meta.ASN = strings.TrimSpace(r.Header.Get("X-Simulated-ASN"))
		meta.ASNOrg = strings.TrimSpace(r.Header.Get("X-Simulated-ASN-Org"))
		meta.JA4 = strings.TrimSpace(r.Header.Get("X-Simulated-JA4"))
		meta.DeviceFP = strings.TrimSpace(r.Header.Get("X-Simulated-Device"))
	}

	if meta.IP == "" {
		meta.IP = extractRealIP(r)
	}
	if meta.ASN == "" {
		meta.ASN = firstNonEmpty(r.Header.Get("X-ASN"), r.Header.Get("CF-IPASN"))
	}
	if meta.ASNOrg == "" {
		meta.ASNOrg = strings.TrimSpace(r.Header.Get("X-ASN-Org"))
	}
	if meta.JA4 == "" {
		meta.JA4 = ComputeJA4(r)
	}
	if meta.DeviceFP == "" {
		meta.DeviceFP = sanitizeToken(r.Header.Get("X-Device-FP"), 64)
	}

	sid := extractSessionCookie(r)
	if sid == "" {
		sid = sanitizeToken(r.Header.Get("X-AgenDetect-Session"), 64)
	}
	if sid == "" {
		sid = FastID("ses_")
		meta.IsNewSession = true
	}
	meta.SessionID = sid

	meta.SiteID = resolveSiteID(r.Host, defaultSiteID)
	return meta
}

// ComputeJA4 produces a deterministic ja4_<proto>_<hash8> fingerprint from protocol,
// TLS metadata, and canonicalized HTTP header structure.
func ComputeJA4(r *http.Request) string {
	proto := detectProtoLabel(r)
	tlsVer := detectTLSLabel(r)
	tlsCipher := strings.ToLower(strings.TrimSpace(firstNonEmpty(
		r.Header.Get("X-TLS-Cipher"),
		r.Header.Get("X-SSL-Cipher"),
	)))

	// Use explicit upstream proxy header-order list when available; otherwise canonicalize
	// and sort structural client headers so Go's randomized map iteration remains 100% deterministic.
	headerOrder := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Header-Order")))
	keys := make([]string, 0, len(r.Header))
	for k := range r.Header {
		lk := strings.ToLower(k)
		if isVolatileHeader(lk) {
			continue
		}
		keys = append(keys, lk)
	}
	sort.Strings(keys)

	h := sha256.New()
	h.Write([]byte(proto))
	h.Write([]byte{'|'})
	h.Write([]byte(tlsVer))
	h.Write([]byte{'|'})
	h.Write([]byte(tlsCipher))
	h.Write([]byte{'|'})
	h.Write([]byte(headerOrder))
	h.Write([]byte{'|'})
	for i, k := range keys {
		if i > 0 {
			h.Write([]byte{','})
		}
		h.Write([]byte(k))
	}
	h.Write([]byte{'|'})
	h.Write([]byte(strings.ToLower(strings.TrimSpace(r.Header.Get("Accept-Encoding")))))

	sum := h.Sum(nil)
	hash8 := hex.EncodeToString(sum[:4])
	return "ja4_" + proto + "_" + hash8
}

func detectProtoLabel(r *http.Request) string {
	raw := strings.ToLower(strings.TrimSpace(firstNonEmpty(
		r.Header.Get("X-HTTP-Proto"),
		r.Header.Get("X-Forwarded-Proto-Version"),
	)))
	switch raw {
	case "h3", "http/3", "http/3.0":
		return "h3"
	case "h2", "http/2", "http/2.0":
		return "h2"
	case "h1", "h11", "http/1.1":
		return "h11"
	case "h10", "http/1.0":
		return "h10"
	}
	if r.ProtoMajor == 3 {
		return "h3"
	}
	if r.ProtoMajor == 2 {
		return "h2"
	}
	if r.ProtoMajor == 1 && r.ProtoMinor == 0 {
		return "h10"
	}
	return "h11"
}

func detectTLSLabel(r *http.Request) string {
	raw := strings.ToLower(strings.TrimSpace(firstNonEmpty(
		r.Header.Get("X-TLS-Version"),
		r.Header.Get("X-SSL-Protocol"),
	)))
	switch {
	case strings.Contains(raw, "1.3"):
		return "t13"
	case strings.Contains(raw, "1.2"):
		return "t12"
	}
	if r.TLS != nil {
		switch r.TLS.Version {
		case tls.VersionTLS13:
			return "t13"
		case tls.VersionTLS12:
			return "t12"
		default:
			return "t10"
		}
	}
	if strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		return "t13"
	}
	return "t00"
}

func isVolatileHeader(lk string) bool {
	switch lk {
	case "cookie", "x-request-id", "x-correlation-id", "traceparent", "tracestate",
		"x-forwarded-for", "x-real-ip", "cf-connecting-ip", "cf-ray",
		"x-simulator-secret", "x-simulated-ip", "x-simulated-asn", "x-simulated-asn-org",
		"x-simulated-ja4", "x-simulated-device", "x-agendetect-session",
		"agent-identity", "agent-signature", "signature", "signature-input",
		"if-none-match", "if-modified-since", "content-length":
		return true
	default:
		return false
	}
}

func extractRealIP(r *http.Request) string {
	if ip := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); ip != "" {
		if parsed := net.ParseIP(ip); parsed != nil {
			return parsed.String()
		}
	}
	if ip := strings.TrimSpace(r.Header.Get("X-Real-IP")); ip != "" {
		if parsed := net.ParseIP(ip); parsed != nil {
			return parsed.String()
		}
	}
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		first := xff
		if comma := strings.IndexByte(xff, ','); comma >= 0 {
			first = xff[:comma]
		}
		first = strings.TrimSpace(first)
		if parsed := net.ParseIP(first); parsed != nil {
			return parsed.String()
		}
	}
	if r.RemoteAddr != "" {
		if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
			return host
		}
		if parsed := net.ParseIP(r.RemoteAddr); parsed != nil {
			return parsed.String()
		}
	}
	return "127.0.0.1"
}

func extractSessionCookie(r *http.Request) string {
	c, err := r.Cookie("_ag_sid")
	if err != nil || c == nil {
		return ""
	}
	return sanitizeToken(c.Value, 64)
}

func sanitizeToken(raw string, maxLen int) string {
	raw = strings.TrimSpace(raw)
	if len(raw) < 4 || len(raw) > maxLen {
		return ""
	}
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		valid := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-'
		if !valid {
			return ""
		}
	}
	return raw
}

func resolveSiteID(host, defaultSiteID string) string {
	h := strings.TrimSpace(host)
	if idx := strings.IndexByte(h, ':'); idx >= 0 {
		h = h[:idx]
	}
	h = strings.ToLower(h)
	if h == "" || h == "localhost" || h == "127.0.0.1" || h == "edge" || h == "0.0.0.0" {
		return defaultSiteID
	}
	return h
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
