package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// serve 用完整中间件链直接跑一个请求：httptest.NewServer 的对端永远是
// 127.0.0.1，验证「来源判断」（写接口鉴权、XFF、限流）必须自己指定 RemoteAddr。
func serve(t *testing.T, app *application, remoteAddr, method, path, body string, headers map[string]string) (int, []byte) {
	t.Helper()
	req := httptest.NewRequest(method, "http://api.example.com"+path, strings.NewReader(body))
	if remoteAddr != "" {
		req.RemoteAddr = remoteAddr
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		app.handler().ServeHTTP(rec, req)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s %s 卡死未返回", method, path)
	}
	return rec.Code, rec.Body.Bytes()
}

// 审计第 1 条：未配置 API_TOKEN 时写接口只放本机回环，远程一律 401；只读分享接口保持公开
func TestWriteAuthNoTokenIsLoopbackOnly(t *testing.T) {
	app := newTestApp(t, config{})

	status, raw := serve(t, app, "127.0.0.1:5000", http.MethodPost, "/api/matrix", `{"papers":[{"title":"本机写入"}]}`, nil)
	if status != http.StatusCreated {
		t.Fatalf("本机写入应 201，得到 %d: %s", status, raw)
	}
	var created struct{ Code string }
	_ = json.Unmarshal(raw, &created)

	for _, path := range []string{"/api/matrix", "/api/extract"} {
		body := `{"papers":[{"title":"远程写入"}]}`
		if path == "/api/extract" {
			body = `{"text":"abc"}`
		}
		status, raw := serve(t, app, "203.0.113.7:5000", http.MethodPost, path, body, nil)
		if status != http.StatusUnauthorized || !strings.Contains(string(raw), "unauthorized") {
			t.Fatalf("%s 远程写入应 401 unauthorized，得到 %d: %s", path, status, raw)
		}
	}
	// 伪造 XFF 也换不来写入权限（没配 TRUSTED_PROXIES 时只认 RemoteAddr）
	status, raw = serve(t, app, "203.0.113.7:5000", http.MethodPost, "/api/matrix",
		`{"papers":[{"title":"伪装"}]}`, map[string]string{"X-Forwarded-For": "127.0.0.1"})
	if status != http.StatusUnauthorized {
		t.Fatalf("伪造 XFF 成 127.0.0.1 仍应 401，得到 %d: %s", status, raw)
	}
	// GET 分享对远程照常公开（第 1 条要求只读接口不受影响）
	if status, raw := serve(t, app, "203.0.113.8:6000", http.MethodGet, "/api/matrix/"+created.Code, "", nil); status != http.StatusOK {
		t.Fatalf("远程只读应 200，得到 %d: %s", status, raw)
	}
}

// 审计第 1 条：配了 API_TOKEN 就必须带 Bearer（本机也不例外），比较用恒定时间
func TestWriteAuthBearerToken(t *testing.T) {
	app := newTestApp(t, config{APIToken: "s3cr3t-token"})
	body := `{"papers":[{"title":"A"}]}`

	cases := []struct {
		name   string
		auth   string
		remote string
		want   int
	}{
		{"不带 Authorization", "", "127.0.0.1:1", http.StatusUnauthorized},
		{"token 错误", "Bearer wrong", "127.0.0.1:1", http.StatusUnauthorized},
		{"只带前缀", "Bearer s3cr3t", "127.0.0.1:1", http.StatusUnauthorized},
		{"更长的前缀匹配", "Bearer s3cr3t-token-x", "127.0.0.1:1", http.StatusUnauthorized},
		{"scheme 不是 Bearer", "Basic YzNjcjN0", "127.0.0.1:1", http.StatusUnauthorized},
		{"scheme 小写", "bearer s3cr3t-token", "127.0.0.1:1", http.StatusCreated},
		{"正确 token 来自远程", "Bearer s3cr3t-token", "203.0.113.9:1", http.StatusCreated},
	}
	for _, c := range cases {
		h := map[string]string{}
		if c.auth != "" {
			h["Authorization"] = c.auth
		}
		status, raw := serve(t, app, c.remote, http.MethodPost, "/api/matrix", body, h)
		if status != c.want {
			t.Errorf("%s: 应 %d，得到 %d: %s", c.name, c.want, status, raw)
		}
	}
	// 401 要告诉客户端怎么带鉴权头
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "http://x/api/extract", strings.NewReader(`{"text":"x"}`))
	req.RemoteAddr = "127.0.0.1:2"
	req.Header.Set("Content-Type", "application/json")
	app.handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || rec.Header().Get("WWW-Authenticate") == "" {
		t.Fatalf("extract 未带 token 应 401 + WWW-Authenticate，得到 %d / %q", rec.Code, rec.Header().Get("WWW-Authenticate"))
	}
	// 只读接口不需要 token（否则分享页打不开）
	if status, _ := serve(t, app, "127.0.0.1:3", http.MethodGet, "/api/health", "", nil); status != http.StatusOK {
		t.Fatalf("health 应公开 200，得到 %d", status)
	}
	if status, _ := serve(t, app, "203.0.113.3:3", http.MethodGet, "/api/health", "", nil); status != http.StatusOK {
		t.Fatalf("远程 health 应 200，得到 %d", status)
	}
}

// 审计第 4 条：写接口强制 application/json，其它类型 415（顺带挡掉绕过预检的简单请求）
func TestWriteRequiresJSONContentType(t *testing.T) {
	app := newTestApp(t, config{})
	body := `{"papers":[{"title":"A"}]}`
	for _, ct := range []string{"text/plain", "application/x-www-form-urlencoded", "application/json", ""} {
		req := httptest.NewRequest(http.MethodPost, "http://api.example.com/api/matrix", strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:9"
		if ct == "" {
			req.Header.Del("Content-Type")
		} else {
			req.Header.Set("Content-Type", ct)
		}
		rec := httptest.NewRecorder()
		app.handler().ServeHTTP(rec, req)
		want := http.StatusUnsupportedMediaType
		if ct == "application/json" {
			want = http.StatusCreated
		}
		if rec.Code != want {
			t.Errorf("Content-Type=%q 应 %d，得到 %d: %s", ct, want, rec.Code, rec.Body.String())
		}
	}
	// 带参数（; charset=utf-8）仍然是合法 JSON
	req := httptest.NewRequest(http.MethodPost, "http://api.example.com/api/matrix", strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:9"
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	rec := httptest.NewRecorder()
	app.handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Errorf("带 charset 的 JSON 应放行，得到 %d: %s", rec.Code, rec.Body.String())
	}
}

// 审计第 9 条：粘在一起的第二个 JSON 文档必须整体拒绝，不能悄悄只吃第一条
func TestTrailingJSONRejected(t *testing.T) {
	app := newTestApp(t, config{})
	for _, body := range []string{
		`{"papers":[{"title":"A"}]}{"papers":[{"title":"B"}]}`,
		`{"papers":[{"title":"A"}]} 多余文本`,
		`{"papers":[{"title":"A"}]}]`,
		`{"papers":[{"title":"A"}]}{`,
	} {
		status, raw := serve(t, app, "127.0.0.1:11", http.MethodPost, "/api/matrix", body, nil)
		if status != http.StatusBadRequest || !strings.Contains(string(raw), "invalid_json") {
			t.Errorf("拖尾 JSON 应 400 invalid_json，得到 %d: %s（body=%s）", status, raw, body)
		}
	}
	// 结尾换行/空格合法，不能误伤
	status, raw := serve(t, app, "127.0.0.1:12", http.MethodPost, "/api/matrix", "{\"papers\":[{\"title\":\"A\"}]}\n \n", nil)
	if status != http.StatusCreated {
		t.Fatalf("正常结尾应 201，得到 %d: %s", status, raw)
	}
	// extract 同样受保护
	status, raw = serve(t, app, "127.0.0.1:13", http.MethodPost, "/api/extract", `{"text":"a"}{"text":"b"}`, nil)
	if status != http.StatusBadRequest {
		t.Fatalf("extract 拖尾应 400，得到 %d: %s", status, raw)
	}
}

// 审计第 10 条：updatedAt / year 越界不再被悄悄截成负数或怪值
func TestUpdatedAtAndYearRangeChecks(t *testing.T) {
	cases := []struct {
		name  string
		paper string
		ok    bool
	}{
		{"updatedAt 合法毫秒", `{"title":"A","updatedAt":1700000000000}`, true},
		{"updatedAt 字符串数字", `{"title":"A","updatedAt":"1700000000000"}`, true},
		{"updatedAt 超 int64", `{"title":"A","updatedAt":9.3e18}`, false},
		{"updatedAt 负数", `{"title":"A","updatedAt":-5}`, false},
		{"updatedAt 带小数", `{"title":"A","updatedAt":1.5}`, false},
		{"updatedAt 对象", `{"title":"A","updatedAt":{"a":1}}`, false},
		{"updatedAt 字符串带小数", `{"title":"A","updatedAt":"1.5"}`, false},
		{"year 数字 1e12", `{"title":"A","year":1e12}`, false},
		{"year 5 位纯数字", `{"title":"A","year":"58862"}`, false},
		{"year 太早", `{"title":"A","year":"0999"}`, false},
		{"year 太晚", `{"title":"A","year":"2200"}`, false},
		{"year 合法", `{"title":"A","year":"2021"}`, true},
		{"year 自由文本", `{"title":"A","year":"c. 2020"}`, true},
		{"year 过长", `{"title":"A","year":"` + strings.Repeat("年", 33) + `"}`, false},
		{"year 空", `{"title":"A","year":""}`, true},
	}
	for _, c := range cases {
		app := newTestApp(t, config{})
		status, raw := serve(t, app, "127.0.0.1:21", http.MethodPost, "/api/matrix", `{"papers":[`+c.paper+`]}`, nil)
		switch {
		case c.ok && status != http.StatusCreated:
			t.Errorf("%s: 应 201，得到 %d: %s", c.name, status, raw)
		case !c.ok && status != http.StatusBadRequest:
			t.Errorf("%s: 应 400 拒掉，得到 %d: %s", c.name, status, raw)
		case !c.ok && !strings.Contains(string(raw), "invalid_paper"):
			t.Errorf("%s: 应报 invalid_paper，得到 %s", c.name, raw)
		}
	}
}

// 审计第 11 条：sourceUrl 只放行 http/https 与站内相对路径，控制字符绕法也拒
func TestSourceURLSchemeCheck(t *testing.T) {
	cases := []struct {
		u    string
		ok   bool
		want string
	}{
		{"https://arxiv.org/abs/2103.10959", true, "https://arxiv.org/abs/2103.10959"},
		{"http://x.co/a", true, "http://x.co/a"},
		{"/papers/a.pdf", true, "/papers/a.pdf"},
		{"/v1/chat/completions?token=abc", true, "/v1/chat/completions?token=abc"},
		{"", true, ""},
		{"   ", true, ""},
		{"javascript:alert(1)", false, ""},
		{"java\tscript:alert(1)", false, ""},
		{" javascript:alert(1)", false, ""},
		{"JaVaScRiPt:alert(1)", false, ""},
		{"data:text/html;base64,PHNjcmlwdD4=", false, ""},
		{"file:///etc/passwd", false, ""},
		{"//evil.example/x", false, ""},
		{"https://u:p@evil.example", false, ""},
		{"mailto:a@b.com", false, ""},
	}
	for _, c := range cases {
		got, err := checkSourceURL(c.u)
		if c.ok {
			if err != nil || got != c.want {
				t.Errorf("checkSourceURL(%q) = %q, %v，期望 %q", c.u, got, err, c.want)
			}
			continue
		}
		if err == nil {
			t.Errorf("checkSourceURL(%q) 应被拒绝，却通过并得到 %q", c.u, got)
		}
	}
	// 端到端：非法 sourceUrl 落库要 400
	app := newTestApp(t, config{})
	if status, raw := serve(t, app, "127.0.0.1:31", http.MethodPost, "/api/matrix",
		`{"papers":[{"title":"A","sourceUrl":"javascript:alert(1)"}]}`, nil); status != http.StatusBadRequest {
		t.Fatalf("javascript: 应 400，得到 %d: %s", status, raw)
	}
	// 非字符串类型也拒绝，不再静默丢弃
	if _, err := sanitizePaper(map[string]any{"title": "A", "sourceUrl": 42}); err == nil {
		t.Error("sourceUrl 非字符串应报错")
	}
}

// 审计第 7 条：分享码 10 位；老的 6 位码判非法而不是 404
func TestShareCodeLength(t *testing.T) {
	if codeLen != 10 {
		t.Fatalf("分享码长度应已升到 10，当前 %d", codeLen)
	}
	app := newTestApp(t, config{})
	status, raw := serve(t, app, "127.0.0.1:41", http.MethodPost, "/api/matrix", `{"papers":[{"title":"A"}]}`, nil)
	if status != http.StatusCreated {
		t.Fatalf("应 201，得到 %d: %s", status, raw)
	}
	var out struct {
		Code string `json:"code"`
		URL  string `json:"url"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Code) != codeLen {
		t.Fatalf("分享码长度 %d，期望 %d: %q", len(out.Code), codeLen, out.Code)
	}
	if !validCode(out.Code) || strings.ContainsAny(out.Code, "0O1I") {
		t.Fatalf("码字符集异常: %q", out.Code)
	}

	if status, raw := serve(t, app, "127.0.0.1:42", http.MethodGet, "/api/matrix/ABCDEF", "", nil); status != http.StatusBadRequest {
		t.Errorf("6 位老码应 400，得到 %d: %s", status, raw)
	}
	if status, raw := serve(t, app, "127.0.0.1:43", http.MethodGet, "/api/matrix/QQQQQQQQQQ", "", nil); status != http.StatusNotFound {
		t.Errorf("10 位但不存在的码应 404，得到 %d: %s", status, raw)
	}
	// 32^10 ≈ 1e15 的空间：连续生成不该出现碰撞
	seen := map[string]bool{}
	for i := 0; i < 3000; i++ {
		c, err := generateCode(codeLen)
		if err != nil {
			t.Fatal(err)
		}
		if seen[c] {
			t.Fatalf("10 位码在 %d 次生成内出现碰撞，随机性不足", i+1)
		}
		seen[c] = true
	}
}

// 审计第 8 条：关闭 HTML 转义（不放大体积）+ 落库前 256KB 硬上限
func TestNoHTMLEscapeAndPayloadCap(t *testing.T) {
	app := newTestApp(t, config{})
	title := `CNN & <U-Net> 对比「引号」"斜杠"`
	status, raw := serve(t, app, "127.0.0.1:51", http.MethodPost, "/api/matrix",
		fmt.Sprintf(`{"papers":[{"title":%q}]}`, title), nil)
	if status != http.StatusCreated {
		t.Fatalf("应 201，得到 %d: %s", status, raw)
	}
	var out struct{ Code string }
	_ = json.Unmarshal(raw, &out)

	status, body := serve(t, app, "127.0.0.1:52", http.MethodGet, "/api/matrix/"+out.Code, "", nil)
	if status != http.StatusOK {
		t.Fatalf("读回应 200，得到 %d: %s", status, body)
	}
	for _, esc := range []string{`\u0026`, `\u003c`, `\u003e`} {
		if bytes.Contains(body, []byte(esc)) {
			t.Errorf("响应里不该出现 HTML 转义 %s:\n%s", esc, body)
		}
	}
	if !strings.Contains(string(body), `CNN & <U-Net> 对比「引号」`) {
		t.Errorf("& 与 < > 应原样出现在响应里: %s", body)
	}
	// papers 走 RawMessage 直传，体积不会被二次序列化放大
	var back struct {
		Papers []map[string]any `json:"papers"`
	}
	if err := json.Unmarshal(body, &back); err != nil {
		t.Fatalf("回读的不是合法 JSON: %v (%s)", err, body)
	}
	if back.Papers[0]["title"] != title {
		t.Errorf("title=%v", back.Papers[0]["title"])
	}

	// 120 篇 × 2600 字节摘要 ≈ 310KB：请求体在 1MB 内，但落库体积超 256KB → 413
	var b strings.Builder
	b.WriteString(`{"papers":[`)
	for i := 0; i < 120; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		b.WriteString(`{"title":"P` + strconv.Itoa(i) + `","abstract":"` + strings.Repeat("a", 2600) + `"}`)
	}
	b.WriteString(`]}`)
	status, raw = serve(t, app, "127.0.0.1:53", http.MethodPost, "/api/matrix", b.String(), nil)
	if status != http.StatusRequestEntityTooLarge || !strings.Contains(string(raw), "payload_too_large") {
		t.Fatalf("超 256KB 应 413 payload_too_large，得到 %d: %s", status, raw)
	}
	if n, err := app.store.countAll(context.Background()); err != nil || n != 1 {
		t.Errorf("被拒的超大矩阵不应落库，当前 %d 条（err %v）", n, err)
	}
}

// 审计第 15 条：并发同一把幂等键只落一行、只出一个码
func TestIdempotencyConcurrentSameKeyOneRow(t *testing.T) {
	app := newTestApp(t, config{})
	srv := httptest.NewServer(app.handler())
	t.Cleanup(srv.Close)

	const n = 12
	body := `{"papers":[{"title":"并发同键"}]}`
	codes := make([]string, n)
	statuses := make([]int, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			req, err := http.NewRequest(http.MethodPost, srv.URL+"/api/matrix", strings.NewReader(body))
			if err != nil {
				t.Error(err)
				return
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", "key-concurrent")
			resp, err := srv.Client().Do(req)
			if err != nil {
				t.Error(err)
				return
			}
			defer resp.Body.Close()
			raw, _ := io.ReadAll(resp.Body)
			statuses[i] = resp.StatusCode
			var out struct{ Code string }
			_ = json.Unmarshal(raw, &out)
			codes[i] = out.Code
		}(i)
	}
	wg.Wait()

	for i := 0; i < n; i++ {
		if statuses[i] != http.StatusCreated {
			t.Fatalf("第 %d 个并发请求状态码 %d（应全部 201）", i+1, statuses[i])
		}
		if codes[i] == "" {
			t.Fatalf("第 %d 个并发请求没有返回分享码", i+1)
		}
		if codes[i] != codes[0] {
			t.Fatalf("同键并发返回了两个不同的码：%s vs %s", codes[0], codes[i])
		}
	}
	if got, err := app.store.countAll(context.Background()); err != nil || got != 1 {
		t.Fatalf("同键并发应只落库 1 行，实际 %d（err %v）", got, err)
	}
	app.idem.mu.Lock()
	defer app.idem.mu.Unlock()
	if len(app.idem.calls) != 0 {
		t.Fatalf("并发结束后 in-flight 未清空: %d", len(app.idem.calls))
	}
	if len(app.idem.entries) != 1 || len(app.idem.claims) != 1 {
		t.Fatalf("缓存/声明数异常: entries=%d claims=%d", len(app.idem.entries), len(app.idem.claims))
	}
}

// 审计第 6 条：同键换请求体是「另一个操作」，必须 409，不能把别人的响应当自己的
func TestIdempotencySameKeyDifferentBody409(t *testing.T) {
	app := newTestApp(t, config{})
	headers := map[string]string{"Idempotency-Key": "key-mismatch"}

	status, raw := serve(t, app, "127.0.0.1:61", http.MethodPost, "/api/matrix", `{"papers":[{"title":"第一份"}]}`, headers)
	if status != http.StatusCreated {
		t.Fatalf("首次应 201，得到 %d: %s", status, raw)
	}
	var first struct{ Code string }
	_ = json.Unmarshal(raw, &first)

	status, raw = serve(t, app, "127.0.0.1:62", http.MethodPost, "/api/matrix", `{"papers":[{"title":"第二份"}]}`, headers)
	if status != http.StatusConflict {
		t.Fatalf("同键换 body 应 409，得到 %d: %s", status, raw)
	}
	if !strings.Contains(string(raw), "idempotency_conflict") {
		t.Errorf("409 响应缺少 idempotency_conflict: %s", raw)
	}
	if strings.Contains(string(raw), first.Code) {
		t.Errorf("409 响应泄露了第一次的分享码: %s", raw)
	}
	if n, err := app.store.countAll(context.Background()); err != nil || n != 1 {
		t.Fatalf("冲突请求不该落库，当前 %d 条（err %v）", n, err)
	}
	// 原来那份重放仍然命中缓存
	status, raw = serve(t, app, "127.0.0.1:63", http.MethodPost, "/api/matrix", `{"papers":[{"title":"第一份"}]}`, headers)
	if status != http.StatusCreated || !strings.Contains(string(raw), first.Code) {
		t.Fatalf("同键同体重放应 201 + 原码，得到 %d: %s", status, raw)
	}
	// 不同路径同键互不影响：键按 path 分桶
	if status, _ = serve(t, app, "127.0.0.1:64", http.MethodPost, "/api/extract", `{"text":"abc"}`, headers); status == http.StatusConflict {
		t.Error("跨路径不应误判幂等冲突")
	}
}

// 错误响应保持可重试，panic 也必须释放 in-flight（否则同键后来者永久等待）
func TestIdempotencyErrorsStayRetryableAndPanicReleases(t *testing.T) {
	app := newTestApp(t, config{})
	mux := http.NewServeMux()
	mux.HandleFunc("POST /boom", func(w http.ResponseWriter, r *http.Request) { panic("boom") })
	h := app.recoverPanic(app.idempotency(mux))

	post := func(path, body string) int {
		req := httptest.NewRequest(http.MethodPost, "http://x"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", "key-panic")
		rec := httptest.NewRecorder()
		done := make(chan struct{})
		go func() {
			h.ServeHTTP(rec, req)
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatalf("%s 卡死：in-flight 未释放", path)
		}
		return rec.Code
	}

	for attempt := 1; attempt <= 2; attempt++ {
		if code := post("/boom", `{"n":1}`); code != http.StatusInternalServerError {
			t.Fatalf("第 %d 次 panic 应被恢复成 500，得到 %d", attempt, code)
		}
		app.idem.mu.Lock()
		inflight, entries, claims := len(app.idem.calls), len(app.idem.entries), len(app.idem.claims)
		app.idem.mu.Unlock()
		if inflight != 0 {
			t.Fatalf("panic 后 in-flight 未清理: %d", inflight)
		}
		if entries != 0 || claims != 0 {
			t.Fatalf("失败的响应不该被缓存/占键: entries=%d claims=%d", entries, claims)
		}
	}
}

// 审计第 6 条：缓存的条数与总字节上限，order/claims 同步收缩
func TestIdempotencyCacheCaps(t *testing.T) {
	c := newIdempotencyCache(time.Minute)
	t.Cleanup(c.close)

	for i := 0; i < idemMaxEntries+50; i++ {
		key := fmt.Sprintf("/api/matrix|k%d|h%d", i, i)
		claim := fmt.Sprintf("/api/matrix|k%d", i)
		c.mu.Lock()
		c.storeLocked(key, &cachedResponse{
			status:    http.StatusCreated,
			body:      []byte("x"),
			expiresAt: time.Now().Add(time.Minute),
			claimKey:  claim,
		})
		c.mu.Unlock()
	}
	c.mu.Lock()
	if len(c.entries) > idemMaxEntries {
		t.Fatalf("条目数失控: %d > %d", len(c.entries), idemMaxEntries)
	}
	if len(c.order) != len(c.entries) {
		t.Fatalf("order 与 entries 不同步: %d vs %d", len(c.order), len(c.entries))
	}
	if c.bytes != len(c.entries) {
		t.Fatalf("bytes 记账错误: %d vs %d", c.bytes, len(c.entries))
	}
	if len(c.claims) > len(c.entries) {
		t.Fatalf("被淘汰的键应同步清掉 claims: claims=%d entries=%d", len(c.claims), len(c.entries))
	}
	for _, k := range c.order {
		if _, ok := c.entries[k]; !ok {
			t.Fatalf("order 里有条目但 entries 已删: %s", k)
		}
	}
	c.mu.Unlock()

	// 单条超过总上限：宁可完全不缓存，也不能把上限顶穿
	big := newIdempotencyCache(time.Minute)
	t.Cleanup(big.close)
	big.storeLocked("huge", &cachedResponse{body: make([]byte, idemMaxBytes+1), expiresAt: time.Now().Add(time.Minute)})
	big.mu.Lock()
	defer big.mu.Unlock()
	if len(big.entries) != 0 || big.bytes != 0 {
		t.Fatalf("超大响应被缓存了: entries=%d bytes=%d", len(big.entries), big.bytes)
	}
}

// 审计第 3 条：没配 TRUSTED_PROXIES 时，伪造 XFF 换不来限流配额
func TestForgedXFFCannotBuyMoreQuota(t *testing.T) {
	app := newTestApp(t, config{})
	var last int
	for i := 0; i < rateExtractLimit+2; i++ {
		last, _ = serve(t, app, "127.0.0.1:70", http.MethodPost, "/api/extract", `{"text":"x"}`,
			map[string]string{"X-Forwarded-For": fmt.Sprintf("9.9.9.%d", i)})
		if i < rateExtractLimit && last != http.StatusServiceUnavailable {
			t.Fatalf("第 %d 次应 503（未配 LLM），得到 %d", i+1, last)
		}
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("伪造 %d 个 XFF 后仍应被限流，得到 %d", rateExtractLimit+2, last)
	}
}

// 配了可信代理后 XFF 才参与解析：不同真实客户端各自有桶
func TestTrustedProxySeparatesClients(t *testing.T) {
	cfg := config{TrustedProxies: parseTrustedProxies("127.0.0.0/8, 10.0.0.0/8", nil)}
	app := newTestApp(t, cfg)
	for i := 0; i < rateExtractLimit+2; i++ {
		status, raw := serve(t, app, "127.0.0.1:80", http.MethodPost, "/api/extract", `{"text":"x"}`,
			map[string]string{"X-Forwarded-For": fmt.Sprintf("9.9.9.%d", i)})
		if status == http.StatusTooManyRequests {
			t.Fatalf("第 %d 个不同客户端被限流: %d %s", i+1, status, raw)
		}
	}
}

// 审计第 3 条：XFF 取「从右往左第一个不可信 hop」，左侧那串是客户端自己写的
func TestClientIPPicksRightmostUntrustedHop(t *testing.T) {
	cfg := config{TrustedProxies: parseTrustedProxies("127.0.0.0/8, 10.0.0.0/8", nil)}
	app := newTestApp(t, cfg)
	cases := []struct {
		remote, xff, want string
	}{
		{"127.0.0.1:1", "203.0.113.9, 198.51.100.2", "198.51.100.2"}, // 最右侧不可信，忽略左边伪造的那串
		{"127.0.0.1:1", "1.1.1.1", "1.1.1.1"},
		{"127.0.0.1:1", "203.0.113.9, 127.0.0.1", "203.0.113.9"},
		{"127.0.0.1:1", "10.1.2.3, 127.0.0.1", "10.1.2.3"},
		{"127.0.0.1:1", "10.1.2.3, 10.1.2.4", "10.1.2.3"}, // 整条链可信 → 取最左
		{"127.0.0.1:1", "", "127.0.0.1"},
		{"127.0.0.1:1", "not-an-ip, 203.0.113.9", "203.0.113.9"},
		{"127.0.0.1:1", "203.0.113.9:8080", "127.0.0.1"}, // 带端口不是合法 IP → 丢弃
		{"198.51.100.5:1", "8.8.8.8", "198.51.100.5"},    // 对端不可信 → 完全忽略 XFF
		{"127.0.0.1:1", "unknown, 2001:db8::1", "2001:db8::1"},
	}
	for _, c := range cases {
		req := httptest.NewRequest(http.MethodGet, "http://x/", nil)
		req.RemoteAddr = c.remote
		if c.xff != "" {
			req.Header.Set("X-Forwarded-For", c.xff)
		}
		if got := app.clientIP(req).String(); got != c.want {
			t.Errorf("remote=%s xff=%q → clientIP=%s，期望 %s", c.remote, c.xff, got, c.want)
		}
	}
	// 超长 XFF 截断到 xffMaxBytes 再解析，不会整条吞进去
	long := strings.Repeat("1.0.0.1,", 200)
	req := httptest.NewRequest(http.MethodGet, "http://x/", nil)
	req.RemoteAddr = "127.0.0.1:1"
	req.Header.Set("X-Forwarded-For", long)
	if got := app.clientIP(req).String(); got != "1.0.0.1" {
		t.Errorf("超长 XFF 解析异常: %q", got)
	}
	if len(parseForwardedChain(long)) > xffMaxBytes/2 {
		t.Errorf("截断未生效，链过长: %d", len(parseForwardedChain(long)))
	}
	// 无法解析的 RemoteAddr → 零值，按不可信处理
	req2 := httptest.NewRequest(http.MethodGet, "http://x/", nil)
	req2.RemoteAddr = "not-an-address"
	if app.clientIP(req2).IsValid() {
		t.Error("无法解析的 RemoteAddr 应返回零值")
	}
	if app.clientIPString(req2) != "unknown" {
		t.Error("零值 IP 的字符串形式应为 unknown")
	}
}

// 审计第 5 条：限流表条目数有上限，海量源地址不会把 map 撑爆
func TestRateLimiterBoundedMap(t *testing.T) {
	rl := newRateLimiter()
	now := time.Now()
	for i := 0; i < rateMaxEntries+500; i++ {
		key := fmt.Sprintf("10.%d.%d.%d", i/65536%256, i/256%256, i%256)
		rl.allow(rl.global, key, rateGlobalLimit, now)
	}
	rl.mu.Lock()
	size := len(rl.global)
	rl.mu.Unlock()
	if size > rateMaxEntries {
		t.Fatalf("限流 map 失控: %d > %d", size, rateMaxEntries)
	}
	if !rl.allow(rl.global, "8.8.8.8", rateGlobalLimit, now) {
		t.Fatal("LRU 淘汰后新键应能进入")
	}
}

// 审计第 5 条原 bug：清理判断必须用 time.Duration，旧写法拿「分钟数」减「秒数」等于 300 分钟才清
func TestRateLimiterPruneUsesDuration(t *testing.T) {
	rl := newRateLimiter()
	base := time.Now().Truncate(time.Hour)
	rl.allow(rl.global, "1.1.1.1", rateGlobalLimit, base)
	rl.allow(rl.global, "2.2.2.2", rateGlobalLimit, base)

	rl.mu.Lock()
	rl.lastRun = base
	rl.mu.Unlock()
	// 只前进 6 分钟：清理必须已经发生
	rl.allow(rl.global, "3.3.3.3", rateGlobalLimit, base.Add(6*time.Minute))

	rl.mu.Lock()
	defer rl.mu.Unlock()
	for _, stale := range []string{"1.1.1.1", "2.2.2.2"} {
		if _, ok := rl.global[stale]; ok {
			t.Fatalf("过期窗口的 %s 未被清理（旧 bug 要 300 分钟才清）", stale)
		}
	}
	if _, ok := rl.global["3.3.3.3"]; !ok {
		t.Fatal("新键应存在")
	}
}

// 审计第 14 条：日志里不出现完整分享码 / 完整幂等键 / 完整 IP
func TestLogRedaction(t *testing.T) {
	if got := logIP(netip.MustParseAddr("203.0.113.77")); got != "203.0.113.x" {
		t.Errorf("IPv4 脱敏异常: %q", got)
	}
	if got := logIP(netip.MustParseAddr("2001:db8:1111:2222::1")); got != "2001:db8:1111:…" {
		t.Errorf("IPv6 脱敏异常: %q", got)
	}
	if got := logIP(netip.Addr{}); got != "unknown" {
		t.Errorf("无效 IP: %q", got)
	}
	k := briefKey("ABCDEFGHJK")
	if !strings.HasPrefix(k, "ABCD") || strings.Contains(k, "EFGHJK") {
		t.Errorf("幂等键脱敏异常: %q", k)
	}
	if briefKey("") != "" {
		t.Error("空键应返回空串")
	}
	if len(briefKey("AB")) != 2+1+8 {
		t.Errorf("短键脱敏长度异常: %q", briefKey("AB"))
	}
	if briefPath(strings.Repeat("x", 40)) != strings.Repeat("x", 24)+"…" {
		t.Error("路径缩写异常")
	}
	// 落库日志确实不含完整码（走一遍真实链路，抓 stdout）
	var buf bytes.Buffer
	app := newTestApp(t, config{})
	app.logger.SetOutput(&buf)
	t.Cleanup(func() { app.logger.SetOutput(io.Discard) })
	status, raw := serve(t, app, "127.0.0.1:99", http.MethodPost, "/api/matrix", `{"papers":[{"title":"日志"}]}`,
		map[string]string{"Idempotency-Key": "very-secret-key-1234567890"})
	if status != http.StatusCreated {
		t.Fatalf("应 201，得到 %d: %s", status, raw)
	}
	logged := buf.String()
	var out struct{ Code string }
	_ = json.Unmarshal(raw, &out)
	if out.Code != "" && strings.Contains(logged, out.Code) {
		t.Errorf("日志出现完整分享码: %s", logged)
	}
	if strings.Contains(logged, "very-secret-key-1234567890") {
		t.Errorf("日志出现完整幂等键: %s", logged)
	}
	if !strings.Contains(logged, "ip=127.0.0.x") {
		t.Errorf("访问日志里的 IP 应脱敏成 /24，得到: %s", logged)
	}
}

// 审计第 14 条：LLM 上游错误不外泄响应体、URL 查询参数与换行
func TestLLMErrorSanitization(t *testing.T) {
	err := upstreamStatusError(500, []byte(`{"error":{"message":"sk-secret-leak","type":"server_error"}}`), "application/json")
	msg := err.Error()
	if strings.Contains(msg, "sk-secret-leak") {
		t.Errorf("错误信息泄露了上游响应体: %q", msg)
	}
	if !strings.Contains(msg, "500") || !strings.Contains(msg, "server_error") {
		t.Errorf("错误信息应保留状态码与类型: %q", msg)
	}
	if e := upstreamStatusError(502, []byte("<html>502 Bad Gateway</html>"), "text/html; charset=utf-8"); !strings.Contains(e.Error(), "502") {
		t.Errorf("非 JSON 错误响应兜底异常: %q", e)
	}

	leaky := "https://api.example.com/v1/chat/completions?access_token=sk-secret-leak"
	e := safeURLError(&url.Error{Op: "Post", URL: leaky, Err: errors.New("dial tcp: lookup api.example.com: no such host")})
	if strings.Contains(e.Error(), "sk-secret-leak") || strings.Contains(e.Error(), "chat/completions") {
		t.Errorf("transport 错误泄露了 URL: %q", e)
	}
	if !strings.Contains(e.Error(), "api.example.com") || !strings.Contains(e.Error(), "域名解析失败") {
		t.Errorf("transport 错误应保留主机名与失败种类: %q", e)
	}
	if got := safeURLError(&url.Error{URL: "https://h/v1/chat/completions", Err: context.DeadlineExceeded}); !strings.Contains(got.Error(), "超时") {
		t.Errorf("超时未归类: %q", got)
	}
	if got := safeURLError(&url.Error{URL: "https://h/v1/chat/completions", Err: errors.New("EOF")}); !strings.Contains(got.Error(), "网络错误") {
		t.Errorf("未知错误兜底: %q", got)
	}
	if got := safeURLError(errors.New("普通错误")); got.Error() != "llm 上游请求失败: 普通错误" {
		t.Errorf("非 url.Error: %q", got)
	}

	if strings.ContainsAny(sanitizeLog("a\nb\rc\t"+strings.Repeat("z", 500), 100), "\n\r\t") {
		t.Error("sanitizeLog 未压掉控制字符（日志注入风险）")
	}
	if len([]rune(sanitizeLog("短", 10))) != 1 {
		t.Error("sanitizeLog 截断异常")
	}

	// 端到端：上游 500 的错误 message 既不进响应也不进日志
	上游 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, `{"error":{"message":"quota exceeded for key sk-leak","type":"rate_limit_error"}}`)
	}))
	t.Cleanup(上游.Close)
	var buf bytes.Buffer
	app := newTestApp(t, config{LLMBaseURL: 上游.URL, LLMAPIKey: "k", LLMModel: "m"})
	app.logger.SetOutput(&buf)
	t.Cleanup(func() { app.logger.SetOutput(io.Discard) })
	status, raw := serve(t, app, "127.0.0.1:91", http.MethodPost, "/api/extract", `{"text":"abc"}`, nil)
	if status != http.StatusServiceUnavailable {
		t.Fatalf("上游 500 应降级 503，得到 %d: %s", status, raw)
	}
	combined := string(raw) + buf.String()
	for _, leak := range []string{"sk-leak", "quota", "sk-secret"} {
		if strings.Contains(combined, leak) {
			t.Errorf("泄露 %q：\n响应=%s\n日志=%s", leak, raw, buf.String())
		}
	}
}

// 审计第 13 条：Shutdown 超时后强制断连并正常返回（不再 Fatalf 把退出码变成 1）
func TestServeForceClosesAfterGraceTimeout(t *testing.T) {
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(2 * time.Second)
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{
			"message": map[string]string{"content": `{"fields":{"title":"慢"},"confidence":0.5}`},
		}}})
	}))
	t.Cleanup(slow.Close)

	app := newTestApp(t, config{LLMBaseURL: slow.URL, LLMAPIKey: "k", LLMModel: "m"})
	old := shutdownGrace
	shutdownGrace = 300 * time.Millisecond
	t.Cleanup(func() { shutdownGrace = old })

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	app.cfg.Port = portOf(ln.Addr().String())
	_ = ln.Close()

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	done := make(chan error, 1)
	go func() { done <- app.serve(ctx) }()

	base := "http://127.0.0.1:" + app.cfg.Port
	client := &http.Client{Timeout: 8 * time.Second}
	var ready bool
	for i := 0; i < 100 && !ready; i++ {
		resp, err := client.Get(base + "/api/health")
		if err == nil {
			_, _ = io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			ready = resp.StatusCode == 200
		} else {
			time.Sleep(20 * time.Millisecond)
		}
	}
	if !ready {
		t.Fatal("服务未就绪")
	}

	inFlight := make(chan struct{})
	go func() {
		defer close(inFlight)
		req, _ := http.NewRequest(http.MethodPost, base+"/api/extract", strings.NewReader(`{"text":"拖住"}`))
		req.Header.Set("Content-Type", "application/json")
		if resp, err := client.Do(req); err == nil {
			_, _ = io.ReadAll(resp.Body)
			_ = resp.Body.Close()
		}
	}()
	time.Sleep(300 * time.Millisecond) // 让在途请求真正进入 handler 并卡在 LLM 上游

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Shutdown 超时应强制关闭并返回 nil，得到 %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("强制关闭未生效，serve 仍阻塞")
	}
	if resp, err := client.Get(base + "/api/health"); err == nil {
		_ = resp.Body.Close()
		t.Fatal("强制关闭后端口仍可访问")
	}
	<-inFlight
}

// 审计第 2 条：HOST 默认回环，addr() 拼接正确
func TestDefaultListenAddrIsLoopback(t *testing.T) {
	t.Setenv("HOST", "")
	t.Setenv("PORT", "")
	t.Setenv("API_TOKEN", "")
	t.Setenv("ALLOWED_ORIGINS", "")
	c := loadConfig()
	if c.Host != "127.0.0.1" {
		t.Errorf("HOST 默认应为 127.0.0.1，得到 %q", c.Host)
	}
	if got := c.addr(); got != "127.0.0.1:8788" {
		t.Errorf("默认监听地址应为 127.0.0.1:8788，得到 %q", got)
	}
	if c.APIToken != "" {
		t.Error("API_TOKEN 默认应为空（空即 fail closed，只放本机）")
	}
	t.Setenv("HOST", "::")
	if got := loadConfig().addr(); got != "[::]:8788" {
		t.Errorf("IPv6 监听地址拼接异常: %q", got)
	}
}

// 审计第 4 条：CORS 不默认 *，未配置时只放本机 origin
func TestCORSNoWildcardByDefault(t *testing.T) {
	t.Setenv("ALLOWED_ORIGINS", "")
	c := loadConfig()
	if c.allowAllOrigin {
		t.Fatal("ALLOWED_ORIGINS 为空时绝不能变成允许任意 origin")
	}
	for _, o := range []string{"http://localhost:5173", "http://127.0.0.1:4173", "http://[::1]:8080", "https://localhost"} {
		if !c.originAllowed(o) {
			t.Errorf("本机 origin %q 应被允许", o)
		}
	}
	for _, o := range []string{"https://evil.example", "http://localhost.evil.example", "http://127.0.0.1.evil.example", "null", "http://localhost:99999", "http://localhost:5173/extra"} {
		if c.originAllowed(o) {
			t.Errorf("未配置的 origin %q 不应被允许", o)
		}
	}
	// 显式配置后按精确列表匹配，且不再放开任意本机端口
	c2 := config{AllowedOrigins: []string{"https://ok.example"}}
	if !c2.originAllowed("https://ok.example") || !c2.originAllowed("HTTPS://OK.EXAMPLE") {
		t.Error("显式白名单应大小写不敏感命中")
	}
	if c2.originAllowed("https://evil.example") || c2.originAllowed("http://localhost:5173") {
		t.Error("显式白名单不应放开其它 origin")
	}
	if !(config{allowAllOrigin: true}).originAllowed("http://anything.example") {
		t.Error("ALLOWED_ORIGINS=* 仍应放开")
	}
	// 未配置时的 origin 只回显本站点白名单，响应头不该出现 *
	app := newTestApp(t, config{})
	req := httptest.NewRequest(http.MethodGet, "http://x/api/health", nil)
	req.Header.Set("Origin", "https://evil.example")
	rec := httptest.NewRecorder()
	app.handler().ServeHTTP(rec, req)
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Errorf("未配置时不应回显任意 origin: %q", got)
	}
	// 带 Authorization 的跨域预检必须放行这个头
	pre := httptest.NewRequest(http.MethodOptions, "http://x/api/matrix", nil)
	pre.Header.Set("Origin", "http://localhost:5173")
	preRec := httptest.NewRecorder()
	app.handler().ServeHTTP(preRec, pre)
	if got := preRec.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:5173" {
		t.Errorf("本机 origin 预检应回显，得到 %q", got)
	}
	if !strings.Contains(preRec.Header().Get("Access-Control-Allow-Headers"), "Authorization") {
		t.Errorf("Allow-Headers 应含 Authorization: %q", preRec.Header().Get("Access-Control-Allow-Headers"))
	}
}

// 审计第 3 条：TRUSTED_PROXIES 解析，非法条目丢弃且不影响启动
func TestParseTrustedProxies(t *testing.T) {
	ps := parseTrustedProxies("10.0.0.0/8, 127.0.0.1, ::1, 2001:db8::/32, 坏值, , not-a-cidr", nil)
	if len(ps) != 4 {
		t.Fatalf("应解析出 4 段，得到 %+v", ps)
	}
	if ps[0].Bits() != 8 || !ps[0].Contains(netip.MustParseAddr("10.9.9.9")) {
		t.Errorf("CIDR 解析异常: %+v", ps[0])
	}
	if ps[1].Bits() != 32 || !ps[1].Contains(netip.MustParseAddr("127.0.0.1")) {
		t.Errorf("裸 IPv4 应补 /32: %+v", ps[1])
	}
	if ps[2].Bits() != 128 || !ps[2].Contains(netip.MustParseAddr("::1")) {
		t.Errorf("裸 IPv6 应补 /128: %+v", ps[2])
	}
	cfg := config{TrustedProxies: ps}
	if !cfg.isTrustedProxy(netip.MustParseAddr("10.1.2.3")) {
		t.Error("10/8 内地址应可信")
	}
	if cfg.isTrustedProxy(netip.MustParseAddr("203.0.113.1")) {
		t.Error("链外地址不应可信")
	}
	if !cfg.isTrustedProxy(netip.MustParseAddr("::ffff:127.0.0.1")) {
		t.Error("4-in-6 回环应归一后可信")
	}
	if cfg.isTrustedProxy(netip.Addr{}) {
		t.Error("零值不应可信")
	}
	if parseTrustedProxies("", nil) != nil {
		t.Error("空配置应为 nil（只认 RemoteAddr）")
	}
}

// 审计第 12 条：读写分离（写池 1 条连接、读池 8 条），并发读写不打架
func TestStoreReadWriterPools(t *testing.T) {
	app := newTestApp(t, config{})
	ctx := context.Background()

	// 写池容量 1：占住唯一一条后，第二条连接必须等（拿不到）
	w1, err := app.store.writeDB.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w1.Close() })
	shortCtx, cancelShort := context.WithTimeout(ctx, 150*time.Millisecond)
	w2, err := app.store.writeDB.Conn(shortCtx)
	cancelShort()
	if err == nil {
		_ = w2.Close()
		t.Error("写池应只允许 1 条连接（SQLite 写必须串行）")
	}
	if w1.Close() != nil {
		t.Error("写连接关闭失败")
	}

	// 读池容量 8：WAL 下读不排队
	var readers []*sql.Conn
	t.Cleanup(func() {
		for _, c := range readers {
			_ = c.Close()
		}
	})
	for i := 0; i < 8; i++ {
		c, err := app.store.readDB.Conn(ctx)
		if err != nil {
			t.Fatalf("读池第 %d 条连接拿不到: %v", i+1, err)
		}
		readers = append(readers, c)
	}
	fullCtx, cancelFull := context.WithTimeout(ctx, 150*time.Millisecond)
	if extra, err := app.store.readDB.Conn(fullCtx); err == nil {
		_ = extra.Close()
		t.Error("读池上限应被限死在 8 条")
	}
	cancelFull()
	for _, c := range readers {
		_ = c.Close()
	}
	readers = nil

	// 并发保存 + 并发读取：不能出现 SQLITE_BUSY 之类的写冲突
	var wg sync.WaitGroup
	errs := make(chan error, 40)
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			payload := fmt.Sprintf(`[{"title":"论文 %d"}]`, i)
			code, err := app.store.save(ctx, payload)
			if err != nil {
				errs <- err
				return
			}
			rec, err := app.store.get(ctx, code)
			if err != nil {
				errs <- err
				return
			}
			if rec == nil || rec.Views != 1 {
				errs <- fmt.Errorf("读取异常: %+v", rec)
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Errorf("并发读写失败: %v", err)
	}
	if n, err := app.store.countAll(ctx); err != nil || n != 20 {
		t.Fatalf("应落库 20 条，实际 %d（err %v）", n, err)
	}
	// views 走单条 UPDATE ... RETURNING，读多次应精确累加
	code, err := app.store.save(ctx, `[{"title":"计数"}]`)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		if _, err := app.store.bumpViews(ctx, code); err != nil {
			t.Fatal(err)
		}
	}
	rec, err := app.store.get(ctx, code)
	if err != nil || rec == nil || rec.Views != 6 {
		t.Fatalf("views 累加异常: %+v (%v)", rec, err)
	}
	// context 取消后查询应立刻失败，说明查询真的带了 ctx
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := app.store.save(cancelled, `[{"title":"x"}]`); err == nil {
		t.Error("已取消的 context 应让写入失败")
	}
}
