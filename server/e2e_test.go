package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTestApp(t *testing.T, cfg config) *application {
	t.Helper()
	cfg.DBPath = filepath.Join(t.TempDir(), "data.db")
	app, err := newApplication(cfg, log.New(io.Discard, "", 0))
	if err != nil {
		t.Fatalf("装配失败: %v", err)
	}
	t.Cleanup(func() {
		app.idem.close()
		app.store.close()
	})
	return app
}

func do(t *testing.T, app *application, method, path string, body any, headers map[string]string) (*http.Response, []byte) {
	t.Helper()
	srv := httptest.NewServer(app.handler())
	t.Cleanup(srv.Close)

	var rd io.Reader
	if body != nil {
		switch b := body.(type) {
		case string:
			rd = strings.NewReader(b)
		case []byte:
			rd = bytes.NewReader(b)
		default:
			bs, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			rd = bytes.NewReader(bs)
		}
	}
	req, err := http.NewRequest(method, srv.URL+path, rd)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp, raw
}

func TestHealthAndIndex(t *testing.T) {
	app := newTestApp(t, config{})
	resp, raw := do(t, app, http.MethodGet, "/api/health", nil, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("health 状态码 %d", resp.StatusCode)
	}
	var h struct {
		OK      bool   `json:"ok"`
		Version string `json:"version"`
	}
	if err := json.Unmarshal(raw, &h); err != nil || !h.OK || h.Version != version {
		t.Fatalf("health 内容异常: %s (%v)", raw, err)
	}
	if _, raw := do(t, app, http.MethodGet, "/", nil, nil); !strings.Contains(string(raw), "litmatrix-server") {
		t.Fatal("根路径应给出服务说明")
	}
}

func TestExtractDegradesWithoutLLM(t *testing.T) {
	app := newTestApp(t, config{})
	resp, raw := do(t, app, http.MethodPost, "/api/extract", map[string]string{"text": "We propose X"}, nil)
	if resp.StatusCode != 503 {
		t.Fatalf("应为 503，得到 %d: %s", resp.StatusCode, raw)
	}
	if strings.Contains(string(raw), "fields") {
		t.Fatalf("降级响应绝不能带字段内容: %s", raw)
	}
	var e map[string]string
	_ = json.Unmarshal(raw, &e)
	if e["error"] != "llm_unavailable" {
		t.Fatalf("error=%v", e["error"])
	}
	// 空文本应被拒
	if resp, _ := do(t, app, http.MethodPost, "/api/extract", map[string]string{"text": "   "}, nil); resp.StatusCode != 400 {
		t.Fatalf("空 text 应 400，得到 %d", resp.StatusCode)
	}
}

// 配置好 LLM（用假的上游服务）时应正常返回 fields/confidence/evidence，并对首次非 JSON 输出重试 1 次
func TestExtractWithFakeLLMRertriesBadJSON(t *testing.T) {
	var calls int
	上游 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			http.NotFound(w, r)
			return
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-key" {
			t.Errorf("未透传 Authorization")
		}
		calls++
		content := "抱歉，我不能输出 JSON"
		if calls > 1 {
			content = "```json\n{\"fields\":{\"title\":\"TransUNet\",\"year\":\"2021\",\"authors\":\"Jieneng Chen\",\"researchQuestion\":\"CNN 缺全局上下文\",\"method\":\"Transformer + U-Net\",\"dataset\":\"ACDC\",\"metrics\":\"Dice 84.68%\",\"conclusion\":\"优于纯 CNN\",\"limitations\":\"小数据收益下降\"},\"confidence\":0.9,\"evidence\":{\"title\":\"TransUNet: Transformers Make Strong Encoders\"}}\n```"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": content}}}})
	}))
	defer 上游.Close()

	app := newTestApp(t, config{LLMBaseURL: 上游.URL, LLMAPIKey: "test-key", LLMModel: "m1"})
	resp, raw := do(t, app, http.MethodPost, "/api/extract", map[string]string{"text": "论文正文……", "title": "TransUNet"}, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("应 200，得到 %d: %s", resp.StatusCode, raw)
	}
	if calls != 2 {
		t.Fatalf("应重试 1 次（共 2 次调用），实际 %d", calls)
	}
	var out struct {
		Fields     map[string]string `json:"fields"`
		Confidence float64           `json:"confidence"`
		Evidence   map[string]string `json:"evidence"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("响应不是 JSON: %v", err)
	}
	if out.Fields["title"] != "TransUNet" || out.Fields["year"] != "2021" {
		t.Fatalf("fields 异常: %+v", out.Fields)
	}
	if out.Confidence < 0 || out.Confidence > 1 {
		t.Fatalf("confidence 越界: %v", out.Confidence)
	}
	if out.Evidence["title"] == "" {
		t.Fatalf("evidence 缺失: %+v", out.Evidence)
	}
}

// LLM 上游挂了也应该 503，不编造
func TestExtractFailsWhenUpstreamDown(t *testing.T) {
	上游 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"error":{"message":"quota exceeded"}}`, http.StatusTooManyRequests)
	}))
	defer 上游.Close()
	app := newTestApp(t, config{LLMBaseURL: 上游.URL, LLMAPIKey: "k", LLMModel: "m"})
	resp, raw := do(t, app, http.MethodPost, "/api/extract", map[string]string{"text": "abc"}, nil)
	if resp.StatusCode != 503 || !strings.Contains(string(raw), "llm_unavailable") {
		t.Fatalf("应 503 llm_unavailable，得到 %d: %s", resp.StatusCode, raw)
	}
}

// LLM_EXTRA_HEADERS 要真的透传到上游；同时验证「BASE_URL 不写 /v1 也能打通」
func TestExtractSendsExtraHeaders(t *testing.T) {
	var 收到Session, 收到Auth, 收到路径 string
	上游 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 只提供 /v1/chat/completions，其它路径一律 404 —— 逼出自动补 /v1 的行为
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		收到路径 = r.URL.Path
		收到Session = r.Header.Get("x-opencode-session")
		收到Auth = r.Header.Get("Authorization")
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{
			"message": map[string]string{"content": `{"fields":{"title":"UNETR","year":"2022"},"confidence":0.8}`},
		}}})
	}))
	defer 上游.Close()

	cfg := config{
		LLMBaseURL: 上游.URL, // 故意不带 /v1
		LLMAPIKey:  "real-key",
		LLMModel:   "m",
		LLMExtraHeaders: map[string]string{
			"x-opencode-session": "sess-42",
			"Authorization":      "Bearer 想用额外头覆盖密钥",
		},
	}
	app := newTestApp(t, cfg)
	resp, raw := do(t, app, http.MethodPost, "/api/extract", map[string]string{"text": "论文正文"}, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("应 200，得到 %d: %s", resp.StatusCode, raw)
	}
	if 收到路径 != "/v1/chat/completions" {
		t.Errorf("路径异常（/v1 未自动补全）: %q", 收到路径)
	}
	if 收到Session != "sess-42" {
		t.Errorf("额外头未透传: %q", 收到Session)
	}
	if 收到Auth != "Bearer real-key" {
		t.Errorf("Authorization 应始终由 LLM_API_KEY 决定，得到 %q", 收到Auth)
	}
}

func TestMatrixRoundTrip(t *testing.T) {
	app := newTestApp(t, config{})
	body := map[string]any{"papers": []any{
		map[string]any{
			"id": "s1", "title": " TransUNet ", "year": float64(2021), "authors": "Jieneng Chen",
			"method": "Transformer", "source": "sample", "updatedAt": float64(1700000000000),
			"evil": map[string]any{"drop": "me"},
		},
		map[string]any{"title": "UNETR", "year": "2021"},
	}}
	resp, raw := do(t, app, http.MethodPost, "/api/matrix", body, nil)
	if resp.StatusCode != 201 {
		t.Fatalf("应 201，得到 %d: %s", resp.StatusCode, raw)
	}
	var created struct {
		Code string `json:"code"`
		URL  string `json:"url"`
	}
	_ = json.Unmarshal(raw, &created)
	if !validCode(created.Code) {
		t.Fatalf("分享码不合规: %q", created.Code)
	}
	if created.URL != "/s/"+created.Code {
		t.Fatalf("url 应为 /s/CODE，得到 %q", created.URL)
	}

	resp, raw = do(t, app, http.MethodGet, "/api/matrix/"+created.Code, nil, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("GET 应 200，得到 %d: %s", resp.StatusCode, raw)
	}
	var got struct {
		Papers    []map[string]any `json:"papers"`
		CreatedAt int64            `json:"createdAt"`
		Views     int64            `json:"views"`
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Papers) != 2 {
		t.Fatalf("papers 数量 %d", len(got.Papers))
	}
	if got.Papers[0]["title"] != "TransUNet" {
		t.Errorf("title 未清理: %v", got.Papers[0]["title"])
	}
	if got.Papers[0]["year"] != "2021" {
		t.Errorf("year 应为字符串 2021: %v", got.Papers[0]["year"])
	}
	if _, ok := got.Papers[0]["evil"]; ok {
		t.Errorf("未知字段应被剔除")
	}
	if got.Papers[0]["source"] != "sample" || got.Papers[1]["source"] != "manual" {
		t.Errorf("source 归一异常: %v / %v", got.Papers[0]["source"], got.Papers[1]["source"])
	}
	if got.Views != 1 {
		t.Errorf("首次访问 views 应为 1，得到 %v", got.Views)
	}
	// createdAt 契约：毫秒时间戳（前端分享页按毫秒渲染，别再当成秒）
	if got.CreatedAt < 1e12 || got.CreatedAt >= 1e13 {
		t.Errorf("createdAt 应为 13 位毫秒时间戳，得到 %v", got.CreatedAt)
	}
	if _, raw := do(t, app, http.MethodGet, "/api/matrix/"+created.Code, nil, nil); !strings.Contains(string(raw), `"views":2`) {
		t.Errorf("第二次访问 views 应为 2")
	}
	// 空 papers / 非法 code
	if resp, _ := do(t, app, http.MethodPost, "/api/matrix", map[string]any{"papers": []any{}}, nil); resp.StatusCode != 400 {
		t.Errorf("空 papers 应 400，得到 %d", resp.StatusCode)
	}
	if resp, _ := do(t, app, http.MethodGet, "/api/matrix/ABC123", nil, nil); resp.StatusCode != 400 {
		t.Errorf("含 1 的 code 应 400，得到 %d", resp.StatusCode)
	}
	if resp, _ := do(t, app, http.MethodGet, "/api/matrix/ZZZZZZZZZZ", nil, nil); resp.StatusCode != 404 {
		t.Errorf("不存在的 code 应 404，得到 %d", resp.StatusCode)
	}
}

func TestIdempotency(t *testing.T) {
	app := newTestApp(t, config{})
	headers := map[string]string{"Idempotency-Key": "key-abc"}
	body := map[string]any{"papers": []any{map[string]any{"title": "A"}}}
	_, raw1 := do(t, app, http.MethodPost, "/api/matrix", body, headers)
	_, raw2 := do(t, app, http.MethodPost, "/api/matrix", body, headers)
	if string(raw1) != string(raw2) {
		t.Fatalf("同键两次响应应一致:\n%s\n%s", raw1, raw2)
	}
	n, err := app.store.countAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("同键重复请求应只落库 1 条，实际 %d 条", n)
	}
}

func TestBodyLimit(t *testing.T) {
	app := newTestApp(t, config{})
	big := make([]byte, maxBodyBytes+1024)
	for i := range big {
		big[i] = 'a'
	}
	payload := append(append([]byte(`{"papers":[{"title":"`), big...), []byte(`"}]}`)...)
	resp, _ := do(t, app, http.MethodPost, "/api/matrix", payload, nil)
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("超过 1MB 应 413，得到 %d", resp.StatusCode)
	}
}

func TestRateLimit(t *testing.T) {
	app := newTestApp(t, config{})
	var last int
	for i := 0; i < 12; i++ {
		resp, _ := do(t, app, http.MethodPost, "/api/extract", map[string]string{"text": "x"}, nil)
		last = resp.StatusCode
		if i < 10 && last != 503 {
			t.Fatalf("第 %d 次应为 503（未配 LLM），得到 %d", i+1, last)
		}
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("第 12 次应被限流 429，得到 %d", last)
	}
}

func TestCORS(t *testing.T) {
	app := newTestApp(t, config{AllowedOrigins: []string{"http://ok.example"}, allowAllOrigin: false})
	resp, _ := do(t, app, http.MethodOptions, "/api/matrix", nil, map[string]string{"Origin": "http://ok.example"})
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("预检应 204，得到 %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "http://ok.example" {
		t.Fatalf("白名单 origin 应回显，得到 %q", got)
	}
	if !strings.Contains(resp.Header.Get("Access-Control-Allow-Headers"), "Idempotency-Key") {
		t.Fatalf("Allow-Headers 应含 Idempotency-Key")
	}
	// 非白名单 origin 不回显
	resp, _ = do(t, app, http.MethodGet, "/api/health", nil, map[string]string{"Origin": "http://evil.example"})
	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("非白名单 origin 不应被允许，得到 %q", got)
	}
}

// panic 恢复：故意注册一个会 panic 的路由，验证 500 且不崩进程
func TestPanicRecovery(t *testing.T) {
	app := newTestApp(t, config{})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /boom", func(w http.ResponseWriter, r *http.Request) { panic("boom") })
	srv := httptest.NewServer(app.recoverPanic(app.cors(mux)))
	defer srv.Close()
	resp, raw := request(t, srv, http.MethodGet, "/boom")
	if resp.StatusCode != 500 || !strings.Contains(string(raw), "internal_error") {
		t.Fatalf("应 500 internal_error，得到 %d: %s", resp.StatusCode, raw)
	}
}

func request(t *testing.T, srv *httptest.Server, method, path string) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp, raw
}

func TestServeGracefulShutdown(t *testing.T) {
	app := newTestApp(t, config{})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	port := portOf(addr)
	_ = ln.Close()
	app.cfg.Port = port

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- app.serve(ctx) }()

	base := "http://127.0.0.1:" + port
	client := &http.Client{Timeout: 2 * time.Second}
	var ready bool
	for i := 0; i < 100; i++ {
		resp, err := client.Get(base + "/api/health")
		if err == nil {
			_, _ = io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if resp.StatusCode == 200 {
				ready = true
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !ready {
		t.Fatalf("服务未在 2s 内就绪: %s", base)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("优雅关闭返回错误: %v", err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("优雅关闭超时")
	}

	resp, err := client.Get(base + "/api/health")
	if err == nil {
		_ = resp.Body.Close()
		t.Fatal("关闭后端口仍可访问，优雅关闭未生效")
	}
}

func portOf(addr string) string {
	if i := strings.LastIndex(addr, ":"); i >= 0 {
		return addr[i+1:]
	}
	return addr
}
