package main

import (
	"encoding/json"
	"log"
	"net"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

type config struct {
	Host   string // 默认只绑 127.0.0.1；公网部署应由反向代理转发，需要直接暴露时显式设 HOST=0.0.0.0
	Port   string
	DBPath string
	// APIToken：写接口（POST /api/matrix、POST /api/extract）的 Bearer 令牌。
	// 留空时写接口只允许本机回环地址访问，远程一律 401（fail closed，而不是「没配就是公开」）。
	APIToken string
	// TrustedProxies：只有 TCP 对端命中这些 CIDR 时才解析 X-Forwarded-For。
	// 默认空 = 永远只信 RemoteAddr，客户端可以自己编 XFF 也影响不了限流与鉴权。
	TrustedProxies     []netip.Prefix
	LLMBaseURL         string
	LLMAPIKey          string
	LLMModel           string
	LLMReasoningEffort string            // OpenAI 兼容的 reasoning_effort，空字符串表示请求体不带该字段
	LLMExtraHeaders    map[string]string // 部分兼容网关需要额外头（如 x-opencode-session）
	AllowedOrigins     []string
	allowAllOrigin     bool
}

func env(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func loadConfig() config {
	c := config{
		Host:               env("HOST", "127.0.0.1"),
		Port:               env("PORT", "8788"),
		DBPath:             env("DB_PATH", "./data.db"),
		APIToken:           strings.TrimSpace(os.Getenv("API_TOKEN")),
		LLMBaseURL:         strings.TrimRight(env("LLM_BASE_URL", ""), "/"),
		LLMAPIKey:          strings.TrimSpace(os.Getenv("LLM_API_KEY")),
		LLMModel:           env("LLM_MODEL", ""),
		LLMReasoningEffort: env("LLM_REASONING_EFFORT", ""),
	}
	c.LLMExtraHeaders = parseExtraHeaders(os.Getenv("LLM_EXTRA_HEADERS"), nil)
	c.TrustedProxies = parseTrustedProxies(os.Getenv("TRUSTED_PROXIES"), nil)

	// CORS：绝不默认 *。未配置时只允许本机 origin；要跨域部署必须显式写 ALLOWED_ORIGINS。
	for _, o := range strings.Split(strings.TrimSpace(os.Getenv("ALLOWED_ORIGINS")), ",") {
		o = strings.TrimSpace(o)
		switch o {
		case "":
			continue
		case "*":
			c.allowAllOrigin = true
		default:
			c.AllowedOrigins = append(c.AllowedOrigins, o)
		}
	}
	return c
}

// addr 监听地址：HOST 可以是 127.0.0.1 / 0.0.0.0 / :: / unix 之外的任意接口地址
func (c config) addr() string {
	return net.JoinHostPort(c.Host, c.Port)
}

// isTrustedProxy 判断 TCP 对端是否是配置的可信代理
func (c config) isTrustedProxy(ip netip.Addr) bool {
	if !ip.IsValid() {
		return false
	}
	if ip.Is4In6() {
		ip = netip.AddrFrom4(ip.As4())
	}
	for _, p := range c.TrustedProxies {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// originAllowed 由 config 决定 CORS 白名单（中间件调用）。
// 三种状态：ALLOWED_ORIGINS=* 全放开；显式列了若干 origin 就精确匹配；
// 一个都没列就是「本机模式」——只放行 localhost / 127.0.0.1 / [::1] 的任意端口。
func (c config) originAllowed(origin string) bool {
	if c.allowAllOrigin {
		return true
	}
	for _, o := range c.AllowedOrigins {
		if strings.EqualFold(o, origin) {
			return true
		}
	}
	if len(c.AllowedOrigins) == 0 {
		return isLocalOrigin(origin)
	}
	return false
}

// isLocalOrigin 判断 origin 是不是本机开发/预览地址。
// 用 url.Parse 而不是正则：既能把 [::1] 这类带方括号的写法归一，也能顺手否掉
// 99999 这种非法端口和带路径的伪 origin。
func isLocalOrigin(origin string) bool {
	u, err := url.Parse(strings.TrimSpace(origin))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	if u.Path != "" && u.Path != "/" {
		return false
	}
	if u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return false
	}
	switch strings.ToLower(u.Hostname()) {
	case "localhost", "127.0.0.1", "::1":
	default:
		return false
	}
	if p := u.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 {
			return false
		}
	}
	return true
}

// parseTrustedProxies 解析 TRUSTED_PROXIES：逗号分隔的 CIDR，也允许写裸 IP（自动补 /32 或 /128）。
// 非法条目逐条告警丢弃，绝不影响启动。
func parseTrustedProxies(raw string, logger *log.Logger) []netip.Prefix {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var out []netip.Prefix
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if p, err := netip.ParsePrefix(part); err == nil {
			out = append(out, p.Masked())
			continue
		}
		if ip, err := netip.ParseAddr(part); err == nil {
			bits := 32
			if ip.Is6() {
				bits = 128
			}
			out = append(out, netip.PrefixFrom(ip, bits))
			continue
		}
		warnf(logger, "告警：TRUSTED_PROXIES 的 %q 既不是 CIDR 也不是 IP，已忽略", part)
	}
	return out
}

// llmReady 三项都配了才认为可用；任何一项缺失都走降级（503），绝不编造字段
func (c config) llmReady() bool {
	return c.LLMBaseURL != "" && c.LLMAPIKey != "" && c.LLMModel != ""
}

func (c config) warn(logger *log.Logger) {
	if !c.llmReady() {
		logger.Printf("告警：LLM 未配置（需要 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL），/api/extract 会返回 503 llm_unavailable，其余接口正常")
	}
	if c.APIToken == "" {
		logger.Printf("写接口未配置 API_TOKEN：POST /api/matrix 与 POST /api/extract 只接受本机回环地址，其余来源一律 401")
		if ip, err := netip.ParseAddr(c.Host); err == nil && !ip.IsLoopback() && !ip.IsUnspecified() {
			logger.Printf("告警：HOST=%s 是非回环地址但没配 API_TOKEN，公网写入会被全部拒掉（这是预期行为，公网部署请设置 API_TOKEN 并由反代转发）", c.Host)
		}
		if ip, err := netip.ParseAddr(c.Host); err == nil && ip.IsUnspecified() {
			logger.Printf("告警：HOST=%s 监听所有网卡但未配置 API_TOKEN，写接口将只对 127.0.0.1 开放", c.Host)
		}
	}
	if len(c.TrustedProxies) == 0 {
		logger.Printf("未配置 TRUSTED_PROXIES：限流与鉴权只认 TCP RemoteAddr，忽略 X-Forwarded-For（放在反代后面时需要配置）")
	} else {
		logger.Printf("已信任 %d 段代理用于解析 X-Forwarded-For", len(c.TrustedProxies))
	}
	if !c.allowAllOrigin && len(c.AllowedOrigins) == 0 {
		logger.Printf("CORS 未配置 ALLOWED_ORIGINS：只允许 localhost / 127.0.0.1 / [::1] 的 origin（不再默认 *）")
	} else if c.allowAllOrigin {
		logger.Printf("告警：ALLOWED_ORIGINS=* 允许任意站点调用本机 API，请确认这是有意为之")
	}
	if n := len(c.LLMExtraHeaders); n > 0 {
		keys := make([]string, 0, n)
		for k := range c.LLMExtraHeaders {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		logger.Printf("已启用 LLM 额外请求头 %d 个: %s（值不打印）", n, strings.Join(keys, ", "))
	}
	if lvl := strings.TrimSpace(c.LLMReasoningEffort); lvl != "" {
		// 只打印档位，密钥任何情况下都不落日志
		logger.Printf("已启用 LLM reasoning_effort=%s", lvl)
	}
}

// versionSuffixRE 匹配结尾的 API 版本段，如 /v1、/v1beta、/v2
var versionSuffixRE = regexp.MustCompile(`/v[0-9]+[A-Za-z0-9_.-]*$`)

// chatURL 兼容 LLM_BASE_URL 的三种写法，都能正确打到 /chat/completions：
//
//	https://host/v1                    → https://host/v1/chat/completions
//	https://host                       → https://host/v1/chat/completions（自动补 /v1）
//	https://host/v1/chat/completions   → 原样使用（有人习惯贴完整地址）
func (c config) chatURL() string {
	base := strings.TrimRight(strings.TrimSpace(c.LLMBaseURL), "/")
	if base == "" {
		return ""
	}
	if strings.HasSuffix(strings.ToLower(base), "/chat/completions") {
		return base
	}
	if !versionSuffixRE.MatchString(base) {
		base += "/v1"
	}
	return base + "/chat/completions"
}

// parseExtraHeaders 解析 LLM_EXTRA_HEADERS（JSON 对象字符串，例如 {"x-opencode-session":"abc"}）。
// 解析失败只告警并忽略，绝不让服务起不来；非法头名/含 CR LF 的值逐条丢弃（防头注入）。
func parseExtraHeaders(raw string, logger *log.Logger) map[string]string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var in map[string]any
	if err := json.Unmarshal([]byte(raw), &in); err != nil {
		warnf(logger, "告警：LLM_EXTRA_HEADERS 不是合法的 JSON 对象字符串，已忽略额外请求头: %v", err)
		return nil
	}
	out := map[string]string{}
	for k, v := range in {
		key := strings.TrimSpace(k)
		if key == "" {
			continue
		}
		var val string
		switch t := v.(type) {
		case string:
			val = t
		case bool:
			val = "false"
			if t {
				val = "true"
			}
		case float64:
			val = strconv.FormatFloat(t, 'f', -1, 64)
		default:
			warnf(logger, "告警：LLM_EXTRA_HEADERS 的 %q 不是标量值（只支持字符串/数字/布尔），已跳过", key)
			continue
		}
		val = strings.TrimSpace(val)
		if val == "" {
			continue
		}
		if !headerNameIsToken(key) {
			warnf(logger, "告警：LLM_EXTRA_HEADERS 的 %q 不是合法头名，已跳过", key)
			continue
		}
		if strings.ContainsAny(val, "\r\n") {
			warnf(logger, "告警：LLM_EXTRA_HEADERS 的 %q 含换行，已跳过（防头注入）", key)
			continue
		}
		out[key] = val
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// headerNameIsToken 按 RFC 7230 的 tchar 判断头名是否合法
func headerNameIsToken(s string) bool {
	if s == "" || strings.ContainsAny(s, " \t") {
		return false
	}
	const tchars = "!#$%&'*+-.^_`|~"
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case strings.ContainsRune(tchars, r):
		default:
			return false
		}
	}
	return true
}

func warnf(logger *log.Logger, format string, args ...any) {
	if logger == nil {
		log.Printf(format, args...)
		return
	}
	logger.Printf(format, args...)
}
