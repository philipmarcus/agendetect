package detector

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const clearanceValidDurationSec = 1800

// MintClearanceToken creates an HMAC-SHA256 signed token bound to sessionID and issue timestamp.
func MintClearanceToken(secret, sessionID string, now time.Time) string {
	tsStr := strconv.FormatInt(now.Unix(), 10)
	sig := computeClearanceHMAC(secret, sessionID, tsStr)
	return tsStr + "." + sig
}

// VerifyClearanceCookie validates the _ag_clearance cookie against sessionID and expiration window.
func VerifyClearanceCookie(r *http.Request, secret, sessionID string, now time.Time) bool {
	if r == nil || secret == "" || sessionID == "" {
		return false
	}
	c, err := r.Cookie("_ag_clearance")
	if err != nil || c == nil || c.Value == "" {
		return false
	}
	return VerifyClearanceToken(secret, sessionID, c.Value, now)
}

// VerifyClearanceToken checks a raw token string (<ts>.<hmac_hex>).
func VerifyClearanceToken(secret, sessionID, token string, now time.Time) bool {
	dot := strings.IndexByte(token, '.')
	if dot <= 0 || dot >= len(token)-1 {
		return false
	}
	tsStr := token[:dot]
	gotHex := token[dot+1:]

	ts, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil {
		return false
	}
	age := now.Unix() - ts
	if age < -60 || age > clearanceValidDurationSec {
		return false
	}

	expectedHex := computeClearanceHMAC(secret, sessionID, tsStr)
	gotBytes, err1 := hex.DecodeString(gotHex)
	expBytes, err2 := hex.DecodeString(expectedHex)
	if err1 != nil || err2 != nil {
		return false
	}
	return hmac.Equal(gotBytes, expBytes)
}

func computeClearanceHMAC(secret, sessionID, tsStr string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(sessionID))
	mac.Write([]byte{'|'})
	mac.Write([]byte(tsStr))
	sum := mac.Sum(nil)
	return hex.EncodeToString(sum[:16]) // 128-bit truncated HMAC tag
}
