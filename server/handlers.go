package main

import (
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type application struct {
	cfg     config
	store   *store
	logger  *log.Logger
	llm     *llmClient
	limiter *rateLimiter
	idem    *idempotencyCache
}

const (
	maxPapersPerMatrix = 500
	shortFieldMax      = 2000
	textFieldMax       = 4000
	sourceURLMax       = 500
	yearMaxLen         = 32
)

func (app *application) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		writeError(w, http.StatusNotFound, "not_found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"service": "litmatrix-server",
		"version": version,
		"endpoints": []string{
			"GET /api/health",
			"POST /api/extract",
			"POST /api/matrix",
			"GET /api/matrix/{code}",
		},
		"llmConfigured": app.llm.ready(),
		"writeAuth":     app.cfg.APIToken != "",
	})
}

func (app *application) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"version":       version,
		"llmConfigured": app.llm.ready(),
		"time":          time.Now().UnixMilli(),
	})
}

// POST /api/extract {"text":"...","title":"..."}
func (app *application) handleExtract(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Text  string `json:"text"`
		Title string `json:"title"`
	}
	if err := decodeJSON(r, &in); err != nil {
		if errors.Is(err, errTooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "body_too_large")
			return
		}
		app.logger.Printf("extract 请求体解析失败: %v", err)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json", "message": "需要 {\"text\":\"...\",\"title\":\"...\"}"})
		return
	}
	if strings.TrimSpace(in.Text) == "" {
		writeError(w, http.StatusBadRequest, "text_required")
		return
	}
	if !app.llm.ready() {
		// 未配置 LLM：明确降级，绝不返回编造字段
		writeError(w, http.StatusServiceUnavailable, "llm_unavailable")
		return
	}
	res, err := app.llm.extract(r.Context(), in.Text, in.Title)
	if err != nil {
		// 上游错误只带状态码/错误类型，不含响应体与密钥（见 llm.go 的 safeUpstreamErr）
		app.logger.Printf("extract 失败（调用方将回退本地规则）: %v", err)
		writeError(w, http.StatusServiceUnavailable, "llm_unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"fields":     res.Fields,
		"confidence": res.Confidence,
		"evidence":   res.Evidence,
	})
}

// POST /api/matrix {"papers":[...]} → {"code":"ABCD2EFGHJ","url":"/s/ABCD2EFGHJ"}
func (app *application) handleCreateMatrix(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Papers []map[string]any `json:"papers"`
	}
	if err := decodeJSON(r, &in); err != nil {
		if errors.Is(err, errTooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "body_too_large")
			return
		}
		app.logger.Printf("matrix 请求体解析失败: %v", err)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json", "message": "需要 {\"papers\":[{...}]}"})
		return
	}
	if len(in.Papers) == 0 {
		writeError(w, http.StatusBadRequest, "papers_required")
		return
	}
	if len(in.Papers) > maxPapersPerMatrix {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "too_many_papers", "max": maxPapersPerMatrix})
		return
	}
	sanitized := make([]map[string]any, 0, len(in.Papers))
	for i, p := range in.Papers {
		pc, err := sanitizePaper(p)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_paper", "index": i, "message": err.Error()})
			return
		}
		sanitized = append(sanitized, pc)
	}
	// 关闭 HTML 转义后再算体积：否则 & < > 会变成 6 个字符的 \u0026，白白撑大存储
	payload, err := marshalNoEscape(sanitized)
	if err != nil {
		app.logger.Printf("序列化矩阵失败: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error")
		return
	}
	if len(payload) > maxPayloadBytes {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
			"error": "payload_too_large",
			"max":   maxPayloadBytes,
			"bytes": len(payload),
		})
		return
	}
	code, err := app.store.save(r.Context(), string(payload))
	if err != nil {
		app.logger.Printf("保存矩阵失败: %v", err)
		writeError(w, http.StatusInternalServerError, "storage_error")
		return
	}
	// 日志不落完整分享码，避免日志外泄就能直接枚举他人矩阵（审计第 14 条）
	app.logger.Printf("矩阵已保存 code=%s… papers=%d bytes=%d", briefKey(code), len(sanitized), len(payload))
	writeJSON(w, http.StatusCreated, map[string]any{"code": code, "url": "/s/" + code})
}

// GET /api/matrix/{code} → {"papers":[...],"createdAt":...,"views":n}
func (app *application) handleGetMatrix(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	if !validCode(code) {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": "invalid_code",
			"len":   codeLen,
		})
		return
	}
	rec, err := app.store.get(r.Context(), code)
	if err != nil {
		app.logger.Printf("读取矩阵 %s… 失败: %v", briefKey(code), err)
		writeError(w, http.StatusInternalServerError, "storage_error")
		return
	}
	if rec == nil {
		writeError(w, http.StatusNotFound, "matrix_not_found")
		return
	}
	w.Header().Set("ETag", strconv.Quote(code))
	// papers 是已校验过的 JSON 原文，用 RawMessage 直传，避免二次解析再序列化把体积放大一倍
	writeJSON(w, http.StatusOK, matrixPayload{
		Code:      rec.Code,
		Papers:    json.RawMessage(rec.Payload),
		CreatedAt: rec.CreatedAt,
		Views:     rec.Views,
	})
}

type matrixPayload struct {
	Code      string          `json:"code"`
	Papers    json.RawMessage `json:"papers"`
	CreatedAt int64           `json:"createdAt"`
	Views     int64           `json:"views"`
}

var (
	// 纯数字年份：4 位才认，5 位以上（如 58862、1e12 误存）一律拒
	year4RE  = regexp.MustCompile(`^\d{4}$`)
	yearBare = regexp.MustCompile(`^\d{5,}$`)
)

// checkYear 年份范围校验（审计第 10 条）：
//   - 4 位数字必须在 1000..2100 之间（含未来一两年预印本）；
//   - 5 位以上的纯数字明显不是年份，直接 400；
//   - 其它自由文本（“c. 2020”“待确认”）只要长度合理就放过。
func checkYear(s string) error {
	switch {
	case s == "":
		return nil
	case yearBare.MatchString(s):
		return errors.New("year 看起来不是年份（纯数字最多 4 位）")
	case year4RE.MatchString(s):
		n, err := strconv.Atoi(s)
		if err != nil || n < 1000 || n > 2100 {
			return errors.New("year 超出合理范围（1000–2100）")
		}
		return nil
	}
	if len([]rune(s)) > yearMaxLen {
		return errors.New("year 过长")
	}
	return nil
}

// checkUpdatedAt 浮点秒/毫秒时间戳转 int64 的范围校验（审计第 10 条）：
// JSON 数字一律是 float64，超过 int64 或带小数直接拒，不再悄悄变成负数或 0。
func checkUpdatedAt(v any) (int64, bool, error) {
	switch t := v.(type) {
	case nil:
		return 0, false, nil
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return 0, false, errors.New("updatedAt 不是有限数值")
		}
		if t < 0 {
			return 0, false, errors.New("updatedAt 不能为负")
		}
		if t != math.Trunc(t) {
			return 0, false, errors.New("updatedAt 必须是整数时间戳")
		}
		if t >= maxInt64AsFloat {
			return 0, false, errors.New("updatedAt 超出 int64 范围")
		}
		return int64(t), true, nil
	case string:
		s := strings.TrimSpace(t)
		if s == "" {
			return 0, false, nil
		}
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			return 0, false, errors.New("updatedAt 必须是整数时间戳")
		}
		return n, true, nil
	default:
		return 0, false, errors.New("updatedAt 类型非法")
	}
}

const maxInt64AsFloat = 9.223372036854776e18 // float64 能精确表示的整数上界（2^63）

// 允许的来源链接协议；javascript:/data:/vbscript:/file: 之类一律拒绝（审计第 11 条）
var allowedURLSchemes = map[string]bool{"http": true, "https": true}

// checkSourceURL 只放行 http/https 绝对地址或以 / 开头的相对路径。
// 关键点：先把控制字符和空白掐掉再判断，否则 `java\tscript:alert(1)`、
// ` javascript:x` 这类绕法会骗过纯前缀检查。
func checkSourceURL(s string) (string, error) {
	if s == "" {
		return "", nil
	}
	clean := strings.Map(func(r rune) rune {
		if r < 0x21 || r == 0x7f { // 控制字符与空格
			return -1
		}
		return r
	}, s)
	if clean == "" {
		return "", nil
	}
	if strings.HasPrefix(clean, "/") && !strings.HasPrefix(clean, "//") {
		return clean, nil // 站内相对路径
	}
	u, err := url.Parse(clean)
	if err != nil {
		return "", errors.New("sourceUrl 无法解析")
	}
	if u.Scheme == "" {
		if strings.Contains(clean, ":") {
			return "", errors.New("sourceUrl 协议不被支持")
		}
		return "", errors.New("sourceUrl 必须是 http/https 绝对地址或相对路径")
	}
	if !allowedURLSchemes[strings.ToLower(u.Scheme)] {
		return "", errors.New("sourceUrl 只允许 http/https")
	}
	if u.Host == "" {
		return "", errors.New("sourceUrl 缺少主机名")
	}
	// 防把凭据塞进 URL 顺带写进日志
	if u.User != nil {
		return "", errors.New("sourceUrl 不允许包含用户名密码")
	}
	return clean, nil
}

// sanitizePaper 只保留白名单字段并限长，拒绝未知字段混入存储
func sanitizePaper(p map[string]any) (map[string]any, error) {
	if len(p) == 0 {
		return nil, errors.New("论文对象为空")
	}
	out := map[string]any{}
	putStr := func(key string, max int) {
		v, ok := p[key]
		if !ok || v == nil {
			return
		}
		var s string
		switch t := v.(type) {
		case string:
			s = t
		case float64:
			s = strconv.FormatFloat(t, 'f', -1, 64)
		case bool:
			s = strconv.FormatBool(t)
		default:
			return // 对象、数组等非法类型直接丢弃
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return
		}
		out[key] = truncateRunes(s, max)
	}
	for _, f := range fieldNames {
		putStr(f, shortFieldMax)
	}
	if y, ok := out["year"].(string); ok {
		if err := checkYear(y); err != nil {
			return nil, err
		}
	}
	putStr("abstract", textFieldMax)
	putStr("extractNote", textFieldMax)
	putStr("id", 64)

	if v, ok := p["sourceUrl"]; ok && v != nil {
		if s, isStr := v.(string); isStr {
			clean, err := checkSourceURL(strings.TrimSpace(s))
			if err != nil {
				return nil, err
			}
			if clean != "" {
				out["sourceUrl"] = truncateRunes(clean, sourceURLMax)
			}
		} else {
			return nil, errors.New("sourceUrl 必须是字符串")
		}
	}

	if s, ok := p["source"].(string); ok {
		switch s {
		case "sample", "pdf", "manual":
			out["source"] = s
		}
	}
	if _, ok := out["source"]; !ok {
		out["source"] = "manual"
	}
	if v, ok := p["updatedAt"]; ok {
		n, keep, err := checkUpdatedAt(v)
		if err != nil {
			return nil, err
		}
		if keep {
			out["updatedAt"] = n
		}
	}
	return out, nil
}
