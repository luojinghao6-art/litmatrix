package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	idemKeyMaxLen    = 128
	idemBodyMaxBytes = 1 << 20
	idemCleanupEvery = time.Minute
	// 缓存规模上限（审计第 6 条）：只缓存 2xx，但键仍会被攻击者撑爆，必须封顶。
	idemMaxEntries = 2048
	idemMaxBytes   = 8 << 20
)

type cachedResponse struct {
	status      int
	contentType string
	body        []byte
	expiresAt   time.Time
	claimKey    string // path|key，淘汰时用来同步清掉 claims
}

// size 供字节上限统计（含结构体本身可忽略，只算 body）
func (c *cachedResponse) size() int { return len(c.body) }

type inFlight struct {
	done   chan struct{}
	result *cachedResponse
}

type idempotencyCache struct {
	mu sync.Mutex
	// ttl 保留窗口，默认 10 分钟
	ttl time.Duration
	// entries 的键是 path|key|sha256(body)：同一把键配不同请求体是两个不同的幂等操作，
	// 不能互相覆盖回放（审计第 6 条）。
	entries map[string]*cachedResponse
	// claims 记录 path|key 上一次用的是哪个 body 摘要，用来把「同键换 body」判成 409
	claims map[string]string
	calls  map[string]*inFlight
	// order 维护插入顺序，超限按最早的淘汰
	order []string
	bytes int
	stop  chan struct{}
}

func newIdempotencyCache(ttl time.Duration) *idempotencyCache {
	c := &idempotencyCache{
		ttl:     ttl,
		entries: map[string]*cachedResponse{},
		claims:  map[string]string{},
		calls:   map[string]*inFlight{},
		order:   make([]string, 0, 64),
		stop:    make(chan struct{}),
	}
	go c.cleanupLoop()
	return c
}

func (c *idempotencyCache) close() { close(c.stop) }

func (c *idempotencyCache) cleanupLoop() {
	t := time.NewTicker(idemCleanupEvery)
	defer t.Stop()
	for {
		select {
		case <-c.stop:
			return
		case now := <-t.C:
			c.mu.Lock()
			for k, v := range c.entries {
				if v.expiresAt.Before(now) {
					c.dropLocked(k, v)
				}
			}
			c.mu.Unlock()
		}
	}
}

// dropLocked 删除一条缓存并同步维护 order/bytes/claims（调用方必须已持有锁）
func (c *idempotencyCache) dropLocked(key string, v *cachedResponse) {
	delete(c.entries, key)
	c.bytes -= v.size()
	if v.claimKey != "" && c.claims[v.claimKey] != "" {
		delete(c.claims, v.claimKey)
	}
	for i, k := range c.order {
		if k == key {
			c.order = append(c.order[:i], c.order[i+1:]...)
			break
		}
	}
}

// storeLocked 写入缓存，顺带执行条数与总字节上限（调用方必须已持有锁）
func (c *idempotencyCache) storeLocked(key string, res *cachedResponse) {
	if res.size() > idemMaxBytes {
		return // 单条就超过总上限：宁可不再缓存，也不能把上限顶穿
	}
	if old, ok := c.entries[key]; ok {
		c.dropLocked(key, old)
	}
	for len(c.entries) >= idemMaxEntries || c.bytes+res.size() > idemMaxBytes {
		if len(c.order) == 0 {
			break // 已经清空仍塞不下（并发写入的极端情况），放弃缓存
		}
		oldest := c.order[0]
		if v, ok := c.entries[oldest]; ok {
			c.dropLocked(oldest, v)
		} else {
			c.order = c.order[1:]
		}
	}
	c.entries[key] = res
	c.order = append(c.order, key)
	c.bytes += res.size()
}

// captureWriter 把响应原样透传给客户端，同时留一份副本用于缓存
type captureWriter struct {
	http.ResponseWriter
	status int
	body   bytes.Buffer
}

func (c *captureWriter) WriteHeader(status int) {
	if c.status == 0 {
		c.status = status
		c.ResponseWriter.WriteHeader(status)
	}
}

func (c *captureWriter) Write(p []byte) (int, error) {
	if c.status == 0 {
		c.status = http.StatusOK
	}
	c.body.Write(p)
	return c.ResponseWriter.Write(p)
}

func (c *captureWriter) Flush() {
	if f, ok := c.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func replayCached(w http.ResponseWriter, res *cachedResponse, fromCache bool) {
	if res == nil {
		writeJSON(w, http.StatusConflict, map[string]string{
			"error":   "idempotency_conflict",
			"message": "同 Idempotency-Key 的上一次请求未成功，请换新 key 重试",
		})
		return
	}
	if fromCache {
		w.Header().Set("X-Idempotent-Replay", "true")
	}
	if res.contentType != "" {
		w.Header().Set("Content-Type", res.contentType)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(res.body)))
	w.WriteHeader(res.status)
	_, _ = w.Write(res.body)
}

// idemCacheKey 幂等缓存键 = path + key + 请求体摘要。
// 只有键没有体摘要的话，「同一把键先后 POST 两份不同矩阵」会把第二份误当成重放返回第一份的分享码。
func idemCacheKey(path, key, bodyHash string) string {
	return path + "|" + key + "|" + bodyHash
}

// readBody 读出请求体并原样塞回去，让下游 handler 还能正常 decode。
// 体积已由 bodyLimit 的 MaxBytesReader 限制在 1MB 以内，这里不会无限吃内存。
func readBody(r *http.Request) ([]byte, error) {
	if r.Body == nil {
		return nil, nil
	}
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, err
	}
	_ = r.Body.Close()
	r.Body = io.NopCloser(bytes.NewReader(b))
	return b, nil
}

// idempotency 只对带 Idempotency-Key 的 POST 生效：
//   - 同键同体 → 命中缓存直接回放，并发时后来者等首个请求完成再回放；
//   - 同键不同体 → 409 idempotency_conflict（不能拿别人的响应当自己的）；
//   - 只缓存 2xx，错误保持可重试；in-flight 记录用 defer 释放，panic 也不会漏键。
func (app *application) idempotency(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
		if key == "" || r.Method != http.MethodPost {
			next.ServeHTTP(w, r)
			return
		}
		if len(key) > idemKeyMaxLen {
			writeError(w, http.StatusBadRequest, "idempotency_key_too_long")
			return
		}
		body, err := readBody(r)
		if err != nil {
			app.logger.Printf("读取幂等请求体失败: %v", err)
			writeError(w, http.StatusBadRequest, "invalid_json")
			return
		}
		sum := sha256.Sum256(body)
		bodyHash := hex.EncodeToString(sum[:])
		path := r.URL.Path
		claimKey := path + "|" + key
		cacheKey := idemCacheKey(path, key, bodyHash)
		c := app.idem

		c.mu.Lock()
		if claimedHash, ok := c.claims[claimKey]; ok && claimedHash != bodyHash {
			c.mu.Unlock()
			// 日志只记键的前 4 位 + 摘要前 8 位，不落完整幂等键（审计第 14 条）
			app.logger.Printf("幂等冲突 %s key=%s…（同键不同请求体）", briefPath(path), briefKey(key))
			writeJSON(w, http.StatusConflict, map[string]string{
				"error":   "idempotency_conflict",
				"message": "该 Idempotency-Key 已用于另一份请求体，请换新 key 重试",
			})
			return
		}
		if hit, ok := c.entries[cacheKey]; ok {
			c.mu.Unlock()
			replayCached(w, hit, true)
			return
		}
		if call, ok := c.calls[cacheKey]; ok {
			c.mu.Unlock()
			select {
			case <-call.done:
				replayCached(w, call.result, true)
			case <-r.Context().Done():
			}
			return
		}
		call := &inFlight{done: make(chan struct{})}
		c.calls[cacheKey] = call
		c.mu.Unlock()

		// 无论正常返回、写失败还是下游 panic，都必须把 in-flight 摘掉并唤醒等待者
		var stored *cachedResponse
		defer func() {
			c.mu.Lock()
			call.result = stored
			delete(c.calls, cacheKey)
			if stored != nil {
				// 只有成功的那次才占住「这把键对应这个请求体」，失败保持可重试
				stored.claimKey = claimKey
				c.claims[claimKey] = bodyHash
				c.storeLocked(cacheKey, stored)
			}
			c.mu.Unlock()
			close(call.done)
		}()

		rec := &captureWriter{ResponseWriter: w}
		next.ServeHTTP(rec, r)

		if rec.status < 200 || rec.status >= 300 || rec.body.Len() > idemBodyMaxBytes {
			app.logger.Printf("幂等键 %s/%s… 的响应状态 %d 不可缓存（错误保持可重试）", briefPath(path), briefKey(key), rec.status)
		} else {
			stored = &cachedResponse{
				status:      rec.status,
				contentType: rec.Header().Get("Content-Type"),
				body:        append([]byte(nil), rec.body.Bytes()...),
				expiresAt:   time.Now().Add(c.ttl),
			}
		}
	})
}

// briefPath 日志用的路径缩写
func briefPath(p string) string {
	if len(p) <= 24 {
		return p
	}
	return p[:24] + "…"
}

// briefKey 幂等键/分享码这类标识，日志只留前 4 位 + 哈希前 8 位（审计第 14 条）
func briefKey(s string) string {
	if s == "" {
		return ""
	}
	h := sha256.Sum256([]byte(s))
	if len(s) <= 4 {
		return s + "#" + hex.EncodeToString(h[:4])
	}
	return s[:4] + "…" + hex.EncodeToString(h[:4])
}
