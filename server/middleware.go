package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"runtime/debug"
	"strings"
	"time"
)

// 请求体上限 1MB
const maxBodyBytes = 1 << 20

type responseRecorder struct {
	http.ResponseWriter
	status int
	bytes  int
}

func (r *responseRecorder) WriteHeader(code int) {
	if r.status == 0 {
		r.status = code
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *responseRecorder) Write(p []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	n, err := r.ResponseWriter.Write(p)
	r.bytes += n
	return n, err
}

func (r *responseRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// writeJSON 关闭 HTML 转义：默认 encoder 会把 < > & 转成 \u003c \u003e \u0026，
// 论文标题/摘要里带这些字符时 1MB 请求能被放大到 5 倍以上（审计第 8 条）。
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if v == nil {
		return
	}
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return // 状态码已发出，无法再改写，只能放弃
	}
}

// marshalNoEscape 与 writeJSON 同一套规则，用于落库前的最终序列化
func marshalNoEscape(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

// xffMaxBytes：XFF 头值先截断再解析，避免超长头被拿来刷内存/日志
const xffMaxBytes = 64

// remoteHostIP 取 TCP 对端 IP（解析不出就返回零值，调用方按「不可信」处理）
func remoteHostIP(r *http.Request) netip.Addr {
	host := r.RemoteAddr
	if h, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		host = h
	}
	// ::ffff:127.0.0.1 这类 4-in-6 归一成 IPv4，方便和 CIDR 比较
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Is4In6() {
			return netip.AddrFrom4(ip.As4())
		}
		return ip
	}
	return netip.Addr{}
}

// parseForwardedChain 把 XFF 值拆成合法 IP 列表；非法条目逐段丢弃。
// 只接受纯 IP 字面量：带端口、带空格夹杂非打印字符、写 "unknown" 的统统不算。
func parseForwardedChain(v string) []netip.Addr {
	if len(v) > xffMaxBytes {
		v = v[:xffMaxBytes]
	}
	out := make([]netip.Addr, 0, 4)
	for _, part := range strings.Split(v, ",") {
		part = strings.TrimSpace(part)
		if part == "" || strings.ContainsAny(part, "\r\n\t") {
			continue
		}
		ip, err := netip.ParseAddr(part)
		if err != nil || !ip.IsValid() {
			continue
		}
		if ip.Is4In6() {
			ip = netip.AddrFrom4(ip.As4())
		}
		out = append(out, ip)
	}
	return out
}

// clientIP 是所有安全判断（限流 key、写接口本机白名单）的唯一来源：
// 默认只认 RemoteAddr，只有对端是配置过的可信代理时才看 X-Forwarded-For，
// 且从右往左找第一个不可信 hop——左边那串是客户端自己填的，不能信。
func (app *application) clientIP(r *http.Request) netip.Addr {
	remote := remoteHostIP(r)
	if !app.cfg.isTrustedProxy(remote) {
		return remote
	}
	chain := parseForwardedChain(r.Header.Get("X-Forwarded-For"))
	for i := len(chain) - 1; i >= 0; i-- {
		if !app.cfg.isTrustedProxy(chain[i]) {
			return chain[i]
		}
	}
	if len(chain) > 0 {
		return chain[0] // 整条链都是可信代理 → 取最左侧
	}
	return remote
}

// clientIPString 给限流/日志用的字符串形式
func (app *application) clientIPString(r *http.Request) string {
	ip := app.clientIP(r)
	if !ip.IsValid() {
		return "unknown"
	}
	return ip.String()
}

// logIP 日志脱敏：保留足以定位问题的粒度（IPv4 /24、IPv6 前 3 组），但不记录完整地址
func logIP(ip netip.Addr) string {
	if !ip.IsValid() {
		return "unknown"
	}
	if ip.Is4() {
		p := ip.As4()
		return fmt.Sprintf("%d.%d.%d.x", p[0], p[1], p[2])
	}
	p6 := ip.As16()
	group := func(i int) uint16 { return uint16(p6[i])<<8 | uint16(p6[i+1]) }
	return fmt.Sprintf("%x:%x:%x:…", group(0), group(2), group(4))
}

// isLoopback 判断是否本机回环（未配置 API_TOKEN 时写接口只放这类来源）
func isLoopback(ip netip.Addr) bool {
	return ip.IsValid() && ip.IsLoopback()
}

func (app *application) recoverPanic(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if err := recover(); err != nil {
				app.logger.Printf("panic %v\n%s", err, debug.Stack())
				writeError(w, http.StatusInternalServerError, "internal_error")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// 访问日志：只记录方法/路径/状态/耗时/IP/大小，绝不打印请求头（含 Authorization 的转发）与请求体
func (app *application) accessLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &responseRecorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		status := rec.status
		if status == 0 {
			status = http.StatusOK
		}
		app.logger.Printf("%s %s %d %s %d ip=%s size=%dB",
			r.Method, r.URL.Path, status,
			time.Since(start).Round(time.Millisecond),
			r.ContentLength, logIP(app.clientIP(r)), rec.bytes)
	})
}

func (app *application) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && app.cfg.originAllowed(origin) {
			if app.cfg.allowAllOrigin {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			} else {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Add("Vary", "Origin")
			}
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key, Authorization, X-Requested-With")
		w.Header().Set("Access-Control-Expose-Headers", "X-Idempotent-Replay, Retry-After")
		w.Header().Set("Access-Control-Max-Age", "600")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// jsonOnly 写接口只接受 application/json，其它类型（text/plain、表单、无 Content-Type）直接 415，
// 顺带挡掉「浏览器简单请求」绕过 CORS 预检的打法。
func (app *application) jsonOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPost, http.MethodPut, http.MethodPatch:
			ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
			base, _, _ := strings.Cut(ct, ";")
			if strings.TrimSpace(base) != "application/json" {
				writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (app *application) bodyLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ContentLength > maxBodyBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "body_too_large")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		next.ServeHTTP(w, r)
	})
}

// decodeJSON 严格解析（拒绝未知字段），并区分“体积超限”和“格式错误”
func decodeJSON(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return errTooLarge
		}
		return err
	}
	// 只接受「流正好结束」：返回 nil 说明后面还粘着第二个 JSON 文档（例如 `{...}{...}`），
	// 必须拒绝，否则同一份 body 里塞两条记录会悄悄生效第一条（审计第 9 条）。
	var tail json.RawMessage
	if err := dec.Decode(&tail); !errors.Is(err, io.EOF) {
		if err == nil {
			return errors.New("请求体包含多余的 JSON 文档")
		}
		return fmt.Errorf("请求体包含多余内容: %w", err)
	}
	return nil
}

var errTooLarge = errors.New("body_too_large")

// requireWriteAuth 只保护写接口（POST /api/...）：
//   - 配了 API_TOKEN：必须带 Authorization: Bearer <token>，用恒定时间比较防时序探测；
//   - 没配 API_TOKEN：写接口只允许本机回环，远程来源一律 401（fail closed）。
//
// GET /api/matrix/{code} 是公开只读，不经过这里。
// 放在限流之后、幂等之前：未授权请求不会先把请求体读进内存，也不会占住幂等槽位。
func (app *application) requireWriteAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		token := app.cfg.APIToken
		if token == "" {
			if isLoopback(app.clientIP(r)) {
				next.ServeHTTP(w, r)
				return
			}
			app.logger.Printf("拒绝远程写入 %s ip=%s（未配置 API_TOKEN，写接口仅允许本机）", r.URL.Path, logIP(app.clientIP(r)))
			w.Header().Set("WWW-Authenticate", `Bearer realm="litmatrix"`)
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		scheme, cred, ok := strings.Cut(r.Header.Get("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") ||
			subtle.ConstantTimeCompare([]byte(strings.TrimSpace(cred)), []byte(token)) != 1 {
			app.logger.Printf("写接口鉴权失败 %s ip=%s", r.URL.Path, logIP(app.clientIP(r)))
			w.Header().Set("WWW-Authenticate", `Bearer realm="litmatrix", error="invalid_token"`)
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		next.ServeHTTP(w, r)
	})
}
