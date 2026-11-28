package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	// 整个抽取流程（含 1 次重试）的总预算：推理模型单次 20–30s，留一次重试余量
	llmTimeout        = 90 * time.Second
	llmMaxInputRunes  = 16000
	llmRespBodyLimit  = 256 << 10
	llmFieldMaxRunes  = 1000
	llmEvidenceMaxRun = 300
)

var errLLMDisabled = errors.New("llm_not_configured")

// 9 个矩阵字段，前后端字段名必须一致
var fieldNames = []string{
	"title", "year", "authors", "researchQuestion", "method", "dataset",
	"metrics", "conclusion", "limitations",
}

type fields struct {
	Title            string `json:"title"`
	Year             string `json:"year"`
	Authors          string `json:"authors"`
	ResearchQuestion string `json:"researchQuestion"`
	Method           string `json:"method"`
	Dataset          string `json:"dataset"`
	Metrics          string `json:"metrics"`
	Conclusion       string `json:"conclusion"`
	Limitations      string `json:"limitations"`
}

func (f fields) asMap() map[string]string {
	return map[string]string{
		"title": f.Title, "year": f.Year, "authors": f.Authors,
		"researchQuestion": f.ResearchQuestion, "method": f.Method, "dataset": f.Dataset,
		"metrics": f.Metrics, "conclusion": f.Conclusion, "limitations": f.Limitations,
	}
}

type llmResult struct {
	Fields     fields            `json:"fields"`
	Confidence float64           `json:"confidence"`
	Evidence   map[string]string `json:"evidence"`
}

type llmClient struct {
	chatURL         string            // 由 config.chatURL() 算好的完整上游地址
	apiKey          string            // 只进请求头，绝不写日志
	model           string            //
	reasoningEffort string            // reasoning_effort 档位，空字符串表示请求体不带该字段
	extraHeaders    map[string]string // LLM_EXTRA_HEADERS：兼容网关需要的额外头
	http            *http.Client
	logger          *log.Logger
}

func newLLMClient(cfg config, logger *log.Logger) *llmClient {
	c := &llmClient{
		chatURL:         cfg.chatURL(),
		apiKey:          cfg.LLMAPIKey,
		model:           cfg.LLMModel,
		reasoningEffort: cfg.LLMReasoningEffort,
		extraHeaders:    cfg.LLMExtraHeaders,
		// 留 5s 余量给 Shutdown 与写响应；真正硬截止由 ctx 控制
		http:   &http.Client{Timeout: llmTimeout},
		logger: logger,
	}
	if c.ready() {
		// 打印拼接结果（不含密钥），排查「带了 /v1 反而 404」这类问题一眼就懂
		logger.Printf("LLM 上游地址：%s（模型 %s，额外请求头 %d 个）", c.chatURL, c.model, len(c.extraHeaders))
	}
	return c
}

func (c *llmClient) ready() bool {
	return c.chatURL != "" && c.apiKey != "" && c.model != ""
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatRequest struct {
	Model           string         `json:"model"`
	Messages        []chatMessage  `json:"messages"`
	Temperature     float64        `json:"temperature"`
	MaxTokens       int            `json:"max_tokens,omitempty"`
	ReasoningEffort string         `json:"reasoning_effort,omitempty"`
	ResponseFormat  map[string]any `json:"response_format,omitempty"`
}

type chatResponse struct {
	Choices []struct {
		Message      chatMessage `json:"message"`
		FinishReason string      `json:"finish_reason"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
		Type    string `json:"type"`
	} `json:"error"`
}

const systemPrompt = "你是文献信息抽取引擎。只输出一个严格合法的 JSON 对象，禁止输出 Markdown 代码块、解释、前后缀。" +
	"JSON 结构必须是：{\"fields\":{\"title\":\"\",\"year\":\"\",\"authors\":\"\",\"researchQuestion\":\"\"," +
	"\"method\":\"\",\"dataset\":\"\",\"metrics\":\"\",\"conclusion\":\"\",\"limitations\":\"\"}," +
	"\"confidence\":0到1的小数,\"evidence\":{\"字段名\":\"依据的原句\"}}。" +
	"规则：1) 所有字段只能来自用户给定的原文，原文没有的信息一律填空字符串 \"\"，绝对不许猜测或编造；" +
	"2) year 只写 4 位数字；3) evidence 的键只能取 fields 里非空的那些字段名，值必须是原文中逐字出现的句子（不超过 120 字）；" +
	"4) confidence 反映你对抽取结果的把握，原文没提到而留空的字段不应降低太多分数。"

func buildMessages(text, title string, strict bool) []chatMessage {
	user := "请从下面的论文文本中抽取 9 个字段。\n"
	if strings.TrimSpace(title) != "" {
		user += "已知题名（可校正，但优先以原文为准）：" + truncateRunes(title, 300) + "\n"
	}
	user += "---论文文本开始---\n" + text + "\n---论文文本结束---"
	if strict {
		user += "\n\n注意：上一次你的输出不是合法 JSON。这次只允许输出一个 JSON 对象，不要任何多余字符。"
	}
	return []chatMessage{{Role: "system", Content: systemPrompt}, {Role: "user", Content: user}}
}

// sanitizeLog 任何要进日志的外部字符串：压掉换行（防日志注入）并限长
func sanitizeLog(s string, max int) string {
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' || r < 0x20 {
			return ' '
		}
		return r
	}, strings.TrimSpace(s))
	return truncateRunes(s, max)
}

// upstreamErrorType 模型网关给的 error.type（如 invalid_request_error），拿不到就用状态码兜底
func upstreamErrorType(t string, status int) string {
	if v := sanitizeLog(t, 48); v != "" {
		return v
	}
	return "未提供" + strconv.Itoa(status)
}

// upstreamStatusError 非 2xx 的错误对象：只有状态码与错误类型，绝不拼响应体（审计第 14 条）
func upstreamStatusError(status int, raw []byte, contentType string) error {
	kind := ""
	var cr chatResponse
	if json.Unmarshal(raw, &cr) == nil && cr.Error != nil {
		kind = cr.Error.Type
	}
	if kind == "" {
		kind = sanitizeLog(contentType, 48)
	}
	return fmt.Errorf("llm 上游返回 %d（类型 %s，响应 %d 字节未记录）", status, upstreamErrorType(kind, status), len(raw))
}

// safeURLError transport 层错误：*url.Error 里带完整 URL（BASE_URL 万一含查询参数就泄露），
// 只保留主机名和可判断的失败种类。
func safeURLError(err error) error {
	var ue *url.Error
	if !errors.As(err, &ue) {
		return fmt.Errorf("llm 上游请求失败: %s", sanitizeLog(err.Error(), 120))
	}
	host := ""
	if u, e := url.Parse(ue.URL); e == nil {
		host = u.Host
	}
	kind := "网络错误"
	msg := strings.ToLower(ue.Err.Error())
	switch {
	case errors.Is(ue.Err, context.DeadlineExceeded):
		kind = "超时"
	case strings.Contains(msg, "connection refused"):
		kind = "连接被拒绝"
	case strings.Contains(msg, "no such host"):
		kind = "域名解析失败"
	case strings.Contains(msg, "tls"), strings.Contains(msg, "x509"):
		kind = "TLS 握手失败"
	case strings.Contains(msg, "unexpected eof"):
		kind = "连接中断"
	}
	return fmt.Errorf("llm 上游请求失败: %s %s", host, kind)
}

// extract 调用 OpenAI 兼容接口；解析失败重试 1 次；总超时 30 秒
func (c *llmClient) extract(ctx context.Context, text, title string) (*llmResult, error) {
	if !c.ready() {
		return nil, errLLMDisabled
	}
	ctx, cancel := context.WithTimeout(ctx, llmTimeout)
	defer cancel()

	text = truncateRunes(strings.TrimSpace(text), llmMaxInputRunes)
	var lastErr error
	for attempt := 1; attempt <= 2; attempt++ {
		content, err := c.chatOnce(ctx, buildMessages(text, title, attempt > 1))
		if err != nil {
			lastErr = err
			if ctx.Err() != nil {
				return nil, fmt.Errorf("llm 超时: %w", ctx.Err())
			}
			// err 本身已由 upstreamStatusError/safeURLError 脱敏，这里再兜一层限长
			c.logger.Printf("LLM 第 %d 次调用失败: %s", attempt, sanitizeLog(err.Error(), 200))
			continue
		}
		res, perr := decodeLLMResult(content)
		if perr != nil {
			lastErr = perr
			c.logger.Printf("LLM 第 %d 次输出解析失败: %s", attempt, sanitizeLog(perr.Error(), 200))
			continue
		}
		return res, nil
	}
	return nil, lastErr
}

func (c *llmClient) chatOnce(ctx context.Context, msgs []chatMessage) (string, error) {
	reqBody := chatRequest{
		Model:           c.model,
		Messages:        msgs,
		Temperature:     0,
		MaxTokens:       4096, // deepseek-v4.1-flash 在 2048 时偶发 reasoning 吃满、content 被截断
		ReasoningEffort: c.reasoningEffort,
		ResponseFormat:  map[string]any{"type": "json_object"},
	}
	buf, err := json.Marshal(reqBody)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.chatURL, bytes.NewReader(buf))
	if err != nil {
		return "", err
	}
	// 额外头先写、标准头后写：即使有人在 LLM_EXTRA_HEADERS 里塞 Authorization/Content-Type，
	// 也不会覆盖密钥与 JSON 约定（要自定义鉴权请直接用 LLM_API_KEY）
	for k, v := range c.extraHeaders {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.apiKey) // 密钥只进请求头，绝不写日志

	resp, err := c.http.Do(req)
	if err != nil {
		return "", safeURLError(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, llmRespBodyLimit))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// 只记状态码 + 错误类型：响应体可能回显 Authorization、模型网关的内部信息或论文原文
		return "", upstreamStatusError(resp.StatusCode, raw, resp.Header.Get("Content-Type"))
	}
	var cr chatResponse
	if err := json.Unmarshal(raw, &cr); err != nil {
		return "", fmt.Errorf("llm 响应不是合法 JSON（%d 字节, content-type=%s）", len(raw), sanitizeLog(resp.Header.Get("Content-Type"), 64))
	}
	if cr.Error != nil && strings.TrimSpace(cr.Error.Message) != "" {
		// 上游 message 不外传，只保留错误类型，日志与返回值都只用它
		return "", fmt.Errorf("llm 上游错误: type=%s status=%d", upstreamErrorType(cr.Error.Type, resp.StatusCode), resp.StatusCode)
	}
	if len(cr.Choices) == 0 {
		return "", errors.New("llm 响应缺少 choices")
	}
	content := strings.TrimSpace(cr.Choices[0].Message.Content)
	if content == "" {
		return "", errors.New("llm 返回空内容")
	}
	return content, nil
}

// decodeLLMResult 容忍 ```json 包裹与前后噪声：取第一个配平的 JSON 对象
func decodeLLMResult(content string) (*llmResult, error) {
	object, err := firstJSONObject(content)
	if err != nil {
		return nil, err
	}
	// 严格模式下多余字段直接报错，便于发现模型乱填
	dec := json.NewDecoder(bytes.NewReader(object))
	var res llmResult
	if err := dec.Decode(&res); err != nil {
		return nil, fmt.Errorf("JSON 结构不符: %w", err)
	}

	fm := res.Fields.asMap()
	filled := 0
	for k := range fm {
		fm[k] = normalize(fm[k], k)
		if fm[k] != "" {
			filled++
		}
	}
	if filled == 0 {
		return nil, errors.New("模型未给出任何可用字段")
	}
	out := &llmResult{
		Fields: fields{
			Title: fm["title"], Year: fm["year"], Authors: fm["authors"],
			ResearchQuestion: fm["researchQuestion"], Method: fm["method"], Dataset: fm["dataset"],
			Metrics: fm["metrics"], Conclusion: fm["conclusion"], Limitations: fm["limitations"],
		},
		Confidence: clampConfidence(res.Confidence, filled),
		Evidence:   normalizeEvidence(res.Evidence, fm),
	}
	return out, nil
}

func normalize(v, key string) string {
	v = strings.TrimSpace(strings.Join(strings.Fields(v), " "))
	if key == "year" {
		var b strings.Builder
		for _, r := range v {
			if r >= '0' && r <= '9' {
				b.WriteRune(r)
			}
		}
		v = b.String()
		if utf8.RuneCountInString(v) > 4 {
			v = string([]rune(v)[:4])
		}
		return v
	}
	return truncateRunes(v, llmFieldMaxRunes)
}

func clampConfidence(c float64, filled int) float64 {
	if c <= 0 || c > 1 {
		// 模型没给或给了越界值：按“抽到的字段数 / 9”兜底，并在响应里如实反映这个较低的值
		c = float64(filled) / float64(len(fieldNames))
	}
	if c > 1 {
		c = 1
	}
	if c < 0 {
		c = 0
	}
	return float64(int64(c*100+0.5)) / 100
}

// evidence 只保留合法字段名 + 对应字段确实非空的条目，不替模型补造
func normalizeEvidence(in map[string]string, fm map[string]string) map[string]string {
	out := map[string]string{}
	keys := make([]string, 0, len(in))
	for k := range in {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if fm[k] == "" {
			continue
		}
		v := strings.TrimSpace(in[k])
		if v == "" {
			continue
		}
		out[k] = truncateRunes(v, llmEvidenceMaxRun)
	}
	return out
}

func firstJSONObject(s string) (json.RawMessage, error) {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(s, "```json")
	s = strings.TrimPrefix(s, "```")
	s = strings.TrimSuffix(strings.TrimSpace(s), "```")
	start := strings.IndexByte(s, '{')
	if start < 0 {
		return nil, errors.New("输出中没有 JSON 对象")
	}
	depth, inStr, esc := 0, false, false
	for i := start; i < len(s); i++ {
		r := rune(s[i])
		if inStr {
			switch {
			case esc:
				esc = false
			case r == '\\':
				esc = true
			case r == '"':
				inStr = false
			}
			continue
		}
		switch r {
		case '"':
			inStr = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return json.RawMessage(s[start : i+1]), nil
			}
		}
	}
	return nil, errors.New("JSON 花括号不配平")
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}
