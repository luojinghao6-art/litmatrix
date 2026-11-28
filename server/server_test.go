package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDecodeLLMResultTolerant(t *testing.T) {
	jsonBody := `{"fields":{"title":"TransUNet: Transformers Make Realistic Bounding Boxes","year":"2021 年","authors":"Jieneng Chen","researchQuestion":"","method":"Transformer","dataset":"","metrics":"","conclusion":"","limitations":""},"confidence":1.4,"evidence":{"title":"TransUNet: Transformers Make Realistic Bounding Boxes","year":"2021","ghost":"不该出现"}}`
	// 模拟模型爱加的客套话 + ```json 代码块
	raw := "好的，这是结果：\n" + "```json\n" + jsonBody + "\n```\n希望有帮助。"
	res, err := decodeLLMResult(raw)
	if err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	if !strings.HasPrefix(res.Fields.Title, "TransUNet") {
		t.Errorf("title=%q", res.Fields.Title)
	}
	if res.Fields.Year != "2021" {
		t.Errorf("year 应只留 4 位数字，得到 %q", res.Fields.Year)
	}
	if res.Confidence > 1 {
		t.Errorf("confidence 应被夹到 1 以内，得到 %v", res.Confidence)
	}
	if _, ok := res.Evidence["ghost"]; ok {
		t.Errorf("evidence 应只允许 9 个字段名")
	}
	if _, ok := res.Evidence["method"]; ok {
		t.Errorf("空字段不应有 evidence")
	}
}

func TestDecodeLLMResultRejectsGarbage(t *testing.T) {
	for _, s := range []string{"抱歉我无法抽取", `{"fields":{"title":"","year":"","authors":"","researchQuestion":"","method":"","dataset":"","metrics":"","conclusion":"","limitations":""}}`, `{不规则`} {
		if _, err := decodeLLMResult(s); err == nil {
			t.Errorf("应当解析失败: %q", s)
		}
	}
}

func TestGenerateCodeCharset(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 3000; i++ {
		c, err := generateCode(codeLen)
		if err != nil {
			t.Fatal(err)
		}
		if !validCode(c) {
			t.Fatalf("生成了非法分享码 %q（含 0/O/1/I 或长度不对）", c)
		}
		seen[c] = true
	}
	if len(seen) < 2500 {
		t.Errorf("码空间分布过窄，只见到 %d 个不同码", len(seen))
	}
}

func TestSanitizePaperWhitelist(t *testing.T) {
	in := map[string]any{
		"title":     "  UNETR  ",
		"year":      float64(2021),
		"method":    "",
		"nested":    map[string]any{"x": 1},
		"source":    "wechat",
		"abstract":  strings.Repeat("长", 5000),
		"updatedAt": float64(1700000000000),
	}
	out, err := sanitizePaper(in)
	if err != nil {
		t.Fatal(err)
	}
	if out["title"] != "UNETR" {
		t.Errorf("title=%v", out["title"])
	}
	if out["year"] != "2021" {
		t.Errorf("year=%v", out["year"])
	}
	for _, bad := range []string{"nested", "ghost"} {
		if _, ok := out[bad]; ok {
			t.Errorf("非法字段 %s 未被剔除", bad)
		}
	}
	if out["source"] != "manual" {
		t.Errorf("source 应回退 manual，得到 %v", out["source"])
	}
	if a, ok := out["abstract"].(string); !ok || len([]rune(a)) != textFieldMax {
		t.Errorf("abstract 应被截断到 %d 字", textFieldMax)
	}
	if v, ok := out["updatedAt"].(int64); !ok || v != 1700000000000 {
		t.Errorf("updatedAt=%v (%T)", out["updatedAt"], out["updatedAt"])
	}
	if _, ok := out["method"]; ok {
		t.Errorf("空字符串字段不应出现在 payload 里")
	}
	if _, err := sanitizePaper(map[string]any{}); err == nil {
		t.Errorf("空对象应报错")
	}
}

// LLM_BASE_URL 的几种写法都必须拼出正确的 /chat/completions 地址
func TestChatURLVariants(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{"https://api.deepseek.com/v1", "https://api.deepseek.com/v1/chat/completions"},
		{"https://api.deepseek.com", "https://api.deepseek.com/v1/chat/completions"},
		{"https://api.deepseek.com/", "https://api.deepseek.com/v1/chat/completions"},
		{"https://host/openai/v1beta", "https://host/openai/v1beta/chat/completions"},
		// 有人直接贴完整地址，就不要再补 /v1
		{"https://host/v1/chat/completions", "https://host/v1/chat/completions"},
		{"", ""},
	}
	for _, c := range cases {
		cfg := config{LLMBaseURL: c.in}
		if got := cfg.chatURL(); got != c.want {
			t.Errorf("chatURL(%q) = %q，期望 %q", c.in, got, c.want)
		}
	}
}

// LLM_EXTRA_HEADERS：合法 JSON 生效；坏 JSON 只丢配置，绝不 panic / 返回错误
func TestParseExtraHeaders(t *testing.T) {
	got := parseExtraHeaders(`{"x-opencode-session":"abc","X-Request-Id":"  42  "}`, nil)
	if got["x-opencode-session"] != "abc" || got["X-Request-Id"] != "42" {
		t.Fatalf("额外头解析异常: %+v", got)
	}
	if n := len(parseExtraHeaders(`{"retry":true,"n":1.5}`, nil)); n != 2 {
		t.Errorf("布尔/数字值应转成字符串，得到 %d 条", n)
	}
	if v := parseExtraHeaders(`{"retry":true}`, nil)["retry"]; v != "true" {
		t.Errorf("retry=%q", v)
	}
	// 非法 JSON 只告警，不阻断启动
	if h := parseExtraHeaders(`{不是JSON`, nil); h != nil {
		t.Errorf("非法 JSON 应返回 nil，得到 %+v", h)
	}
	if h := parseExtraHeaders(`["a","b"]`, nil); h != nil {
		t.Errorf("不是对象应返回 nil，得到 %+v", h)
	}
	if h := parseExtraHeaders(``, nil); h != nil {
		t.Errorf("空值应返回 nil，得到 %+v", h)
	}
	// 非法头名与含换行的值逐条丢弃（防头注入）
	h := parseExtraHeaders(`{"bad name":"v","带中文":"v","ok":"a\r\nb","nested":{"x":1},"good":"y"}`, nil)
	if len(h) != 1 || h["good"] != "y" {
		t.Errorf("应只保留 good，得到 %+v", h)
	}
}

// 确保 payload 里的 papers 能被前端按数组解析（键顺序稳定，便于 diff）
func TestPayloadRoundTrip(t *testing.T) {
	docs := []map[string]any{}
	for _, p := range []map[string]any{{"title": "B", "year": "2020"}, {"title": "A"}} {
		s, err := sanitizePaper(p)
		if err != nil {
			t.Fatal(err)
		}
		docs = append(docs, s)
	}
	b, err := json.Marshal(docs)
	if err != nil {
		t.Fatal(err)
	}
	first := string(b)
	b2, _ := json.Marshal(docs)
	if first != string(b2) {
		t.Errorf("序列化不稳定:\n%s\n%s", first, string(b2))
	}
	if !strings.Contains(first, `"title":"B"`) {
		t.Errorf("payload 缺少字段: %s", first)
	}
}
