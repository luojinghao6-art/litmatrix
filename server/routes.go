package main

import (
	"log"
	"net/http"
	"os"
	"time"
)

// routes 组装中间件链：
// panic 恢复 → 访问日志 → CORS → 限流 → 只收 JSON → 写接口鉴权 → 体积上限 → 幂等 → mux
//
// 限流排在鉴权前面，是为了让带错 token 的爆破也被按 IP 计次；
// 鉴权排在幂等前面，未授权请求不会先把 1MB 请求体读进内存、也不会占住幂等键。
func (app *application) routes(mux *http.ServeMux) http.Handler {
	return app.recoverPanic(app.accessLog(app.cors(app.rateLimit(app.jsonOnly(app.requireWriteAuth(app.bodyLimit(app.idempotency(mux))))))))
}

// handler 注册路由并套上中间件（main 与测试共用，保证被测代码=线上代码）
func (app *application) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", app.handleHealth)
	mux.HandleFunc("POST /api/extract", app.handleExtract)
	mux.HandleFunc("POST /api/matrix", app.handleCreateMatrix)
	mux.HandleFunc("GET /api/matrix/{code}", app.handleGetMatrix)
	mux.HandleFunc("GET /", app.handleIndex)
	return app.routes(mux)
}

// newApplication 便于测试里按配置装配一套完整服务
func newApplication(cfg config, logger *log.Logger) (*application, error) {
	st, err := openStore(cfg.DBPath, logger)
	if err != nil {
		return nil, err
	}
	return &application{
		cfg:     cfg,
		store:   st,
		logger:  logger,
		llm:     newLLMClient(cfg, logger),
		limiter: newRateLimiter(),
		idem:    newIdempotencyCache(10 * time.Minute),
	}, nil
}

func quietLogger() *log.Logger { return log.New(os.Stdout, "", log.LstdFlags|log.Lmsgprefix) }
