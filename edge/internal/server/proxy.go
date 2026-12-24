package server

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
)

const injectedScriptTag = `<script src="/_ag/agent-guard.js" async></script>`
const maxHTMLModifyBytes = 6 << 20 // 6 MiB safety cap

func newUpstreamProxy(upstreamRaw string) (*httputil.ReverseProxy, error) {
	target, err := url.Parse(upstreamRaw)
	if err != nil || target.Scheme == "" || target.Host == "" {
		return nil, errors.New("invalid UPSTREAM_URL: " + upstreamRaw)
	}

	rp := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.SetXForwarded()
			if pr.In.Host != "" {
				pr.Out.Header.Set("X-Forwarded-Host", pr.In.Host)
			}
			// Let Go's http.Transport transparently handle gzip decompression so ModifyResponse
			// receives uncompressed HTML without Content-Length mismatches.
			pr.Out.Header.Del("Accept-Encoding")
		},
		ModifyResponse: injectBeaconIntoHTML,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":      false,
				"error":   "upstream_unreachable",
				"message": err.Error(),
			})
		},
	}
	return rp, nil
}

func injectBeaconIntoHTML(resp *http.Response) error {
	if resp == nil || resp.Body == nil {
		return nil
	}
	if resp.StatusCode == http.StatusSwitchingProtocols ||
		resp.StatusCode == http.StatusNoContent ||
		resp.StatusCode == http.StatusNotModified {
		return nil
	}
	if resp.Request != nil && resp.Request.Method == http.MethodHead {
		return nil
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if !strings.Contains(ct, "text/html") {
		return nil
	}

	ce := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Encoding")))
	if ce != "" && ce != "gzip" && ce != "identity" {
		// Leave brotli/zstd untouched
		return nil
	}

	origBody := resp.Body
	defer origBody.Close()

	var reader io.Reader = origBody
	if ce == "gzip" {
		gz, err := gzip.NewReader(origBody)
		if err != nil {
			return nil
		}
		defer gz.Close()
		reader = gz
	}

	raw, err := io.ReadAll(io.LimitReader(reader, maxHTMLModifyBytes+1))
	if err != nil {
		return err
	}
	if len(raw) > maxHTMLModifyBytes {
		// Too large to buffer; pass through untouched (decompressing if we already read gzip)
		resp.Header.Del("Content-Encoding")
		resp.Body = io.NopCloser(io.MultiReader(bytes.NewReader(raw), reader))
		resp.ContentLength = -1
		resp.Header.Del("Content-Length")
		return nil
	}

	modified := InjectAgentGuardTag(raw)
	resp.Header.Del("Content-Encoding")
	resp.Header.Del("Transfer-Encoding")
	resp.Body = io.NopCloser(bytes.NewReader(modified))
	resp.ContentLength = int64(len(modified))
	resp.Header.Set("Content-Length", strconv.Itoa(len(modified)))
	return nil
}

// InjectAgentGuardTag inserts <script src="/_ag/agent-guard.js" async></script> before </head>
// or </body> if agent-guard.js / agendetect.js is not already present.
func InjectAgentGuardTag(htmlBytes []byte) []byte {
	if len(htmlBytes) == 0 {
		return htmlBytes
	}
	lower := bytes.ToLower(htmlBytes)
	if bytes.Contains(lower, []byte("agent-guard.js")) || bytes.Contains(lower, []byte("agendetect.js")) {
		return htmlBytes
	}

	tag := []byte(injectedScriptTag)
	if idx := bytes.Index(lower, []byte("</head>")); idx >= 0 {
		out := make([]byte, 0, len(htmlBytes)+len(tag))
		out = append(out, htmlBytes[:idx]...)
		out = append(out, tag...)
		out = append(out, htmlBytes[idx:]...)
		return out
	}
	if idx := bytes.Index(lower, []byte("</body>")); idx >= 0 {
		out := make([]byte, 0, len(htmlBytes)+len(tag))
		out = append(out, htmlBytes[:idx]...)
		out = append(out, tag...)
		out = append(out, htmlBytes[idx:]...)
		return out
	}

	out := make([]byte, 0, len(htmlBytes)+len(tag))
	out = append(out, htmlBytes...)
	out = append(out, tag...)
	return out
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (s *statusRecorder) WriteHeader(code int) {
	if !s.wrote {
		s.status = code
		s.wrote = true
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(b []byte) (int, error) {
	if !s.wrote {
		s.status = http.StatusOK
		s.wrote = true
	}
	return s.ResponseWriter.Write(b)
}

func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if hj, ok := s.ResponseWriter.(http.Hijacker); ok {
		return hj.Hijack()
	}
	return nil, nil, errors.New("hijacker not supported")
}
