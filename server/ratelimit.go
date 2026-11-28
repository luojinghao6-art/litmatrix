package main

import (
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	rateGlobalLimit  = 60 // 每个 IP 每分钟 60 次
	rateExtractLimit = 10 // /api/extract 更严格
	pruneEvery       = 5 * time.Minute
	// rateMaxEntries：两张表的条目上限。攻击者用海量源地址（或伪造 XFF）不会把 map 撑爆，
	// 超限先清过期项，还满就淘汰最久未活跃的条目（近似 LRU），保证内存有界。
	rateMaxEntries = 10000
)

type counter struct {
	window int64 // 分钟桶
	count  int
	seen   int64 // 单调递增的活跃序号，用于淘汰
}

type rateLimiter struct {
	mu      sync.Mutex
	global  map[string]*counter
	extract map[string]*counter
	lastRun time.Time // 上次清理的墙上时间（和 pruneEvery 同一单位）
	tick    int64
}

func newRateLimiter() *rateLimiter {
	return &rateLimiter{
		global:  map[string]*counter{},
		extract: map[string]*counter{},
		lastRun: time.Now(),
	}
}

// allow 固定窗口计数：窗口是「分钟桶」，跨分钟自动重置。
//
// 之前这里写的是 `window-rl.lastPrune > int64(pruneEvery/time.Second)`：
// 左边是分钟、右边是秒，等价于 300 分钟才清一次（审计第 5 条）。
// 现在清理判断统一用 time.Duration 比较墙上时钟，条目数上限单独处理。
func (rl *rateLimiter) allow(m map[string]*counter, key string, limit int, now time.Time) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	window := now.Unix() / 60
	if now.Sub(rl.lastRun) >= pruneEvery {
		rl.lastRun = now
		rl.pruneMap(rl.global, window)
		rl.pruneMap(rl.extract, window)
	}

	rl.tick++
	c := m[key]
	if c == nil {
		if len(m) >= rateMaxEntries && !rl.evictOldest(m, window) {
			// 清完还是满（极端情况：一分钟内来了一万个不同 IP）→ 宁可拒绝新键也不涨内存
			return false
		}
		m[key] = &counter{window: window, count: 1, seen: rl.tick}
		return true
	}
	if c.window != window {
		c.window = window
		c.count = 1
		c.seen = rl.tick
		return true
	}
	c.seen = rl.tick
	if c.count >= limit {
		return false
	}
	c.count++
	return true
}

// pruneMap 删掉不属于当前窗口的过期条目
func (rl *rateLimiter) pruneMap(m map[string]*counter, window int64) {
	for k, v := range m {
		if v.window != window {
			delete(m, k)
		}
	}
}

// evictOldest 淘汰一半最久未活跃的条目；返回是否真的腾出了空间
func (rl *rateLimiter) evictOldest(m map[string]*counter, window int64) bool {
	rl.pruneMap(m, window)
	if len(m) < rateMaxEntries {
		return true
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return m[keys[i]].seen < m[keys[j]].seen })
	for _, k := range keys[:len(keys)/2] {
		delete(m, k)
	}
	return len(m) < rateMaxEntries
}

func secondsToNextWindow(now time.Time) string {
	return strconv.Itoa(60 - int(now.Unix()%60))
}

func (app *application) rateLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions || !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		// 限流 key 来自 app.clientIP：没配 TRUSTED_PROXIES 时永远是 RemoteAddr，
		// 客户端自造 X-Forwarded-For 换不来新的配额。
		ip := app.clientIPString(r)
		now := time.Now()
		if !app.limiter.allow(app.limiter.global, ip, rateGlobalLimit, now) {
			w.Header().Set("Retry-After", secondsToNextWindow(now))
			writeError(w, http.StatusTooManyRequests, "rate_limited")
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/api/extract" {
			if !app.limiter.allow(app.limiter.extract, ip, rateExtractLimit, now) {
				w.Header().Set("Retry-After", secondsToNextWindow(now))
				writeError(w, http.StatusTooManyRequests, "extract_rate_limited")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
