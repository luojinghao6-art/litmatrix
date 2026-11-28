package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const version = "0.3.0"

// shutdownGrace 优雅关闭等待在途请求的上限；测试里会调小它验证强制关闭。
// 必须大于 LLM 单次抽取的 90 秒硬超时，否则关服会砍掉在途抽取。
var shutdownGrace = 100 * time.Second

// shutdownGraceFromEnv 读取 SHUTDOWN_GRACE_SECONDS（秒）；缺失/非法/非正数返回 0，表示沿用默认值
func shutdownGraceFromEnv() time.Duration {
	v := strings.TrimSpace(os.Getenv("SHUTDOWN_GRACE_SECONDS"))
	if v == "" {
		return 0
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		return 0
	}
	return time.Duration(n) * time.Second
}

func main() {
	cfg := loadConfig()
	logger := log.New(os.Stdout, "", log.LstdFlags|log.Lmsgprefix)
	cfg.warn(logger) // LLM / 鉴权 / CORS 未配置都只告警，不退出
	if d := shutdownGraceFromEnv(); d > 0 {
		shutdownGrace = d
	}

	app, err := newApplication(cfg, logger)
	if err != nil {
		logger.Fatalf("初始化失败: %v", err)
	}
	// 资源关闭集中在一个 defer 里，serve 无论正常返回还是报错都会执行
	defer app.close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := app.serve(ctx); err != nil {
		logger.Fatalf("服务异常退出: %v", err)
	}
	logger.Printf("已关闭")
}

// close 释放幂等缓存的清理协程与两个连接池
func (app *application) close() {
	app.idem.close()
	app.store.close()
}

// serve 启动监听并等待 ctx 取消；取消后给在途请求最多 shutdownGrace 收尾。
// 关键点（审计第 13 条）：Shutdown 超时不是致命错误——强制 Close 断开连接后正常返回 nil，
// 不再让 main 走 Fatalf 把退出码变成 1；再来一个信号则直接 Close，不等第二次宽限期。
func (app *application) serve(ctx context.Context) error {
	srv := &http.Server{
		Addr:              app.cfg.addr(),
		Handler:           app.handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       45 * time.Second,
		WriteTimeout:      90 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		app.logger.Printf("litmatrix server v%s 监听 http://%s  (HOST=%s, DB_PATH=%s, LLM=%v, 写接口鉴权=%s)",
			version, app.cfg.addr(), app.cfg.Host, app.cfg.DBPath, app.llm.ready(), authModeLabel(app.cfg))
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	select {
	case err := <-errCh:
		// 监听失败属于启动期错误，交给调用方决定（main 里仍是 Fatalf）
		return err
	case <-ctx.Done():
		app.logger.Printf("收到退出信号，开始优雅关闭（在途请求最多等 %s）…", shutdownGrace)
	}

	// 第二次信号（Ctrl-C 按两下）→ 立即强制断开，不再等宽限期
	force, stop2 := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop2()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
	defer cancel()

	shutdownDone := make(chan error, 1)
	go func() { shutdownDone <- srv.Shutdown(shutdownCtx) }()

	select {
	case err := <-shutdownDone:
		if err != nil {
			app.logger.Printf("优雅关闭未完成（%v），强制断开剩余连接", err)
			_ = srv.Close()
		}
		return nil
	case <-force.Done():
		app.logger.Printf("再次收到退出信号，强制关闭剩余连接")
		_ = srv.Close()
		return nil
	}
}

// authModeLabel 日志用：写接口是 token 鉴权还是仅本机
func authModeLabel(c config) string {
	if c.APIToken != "" {
		return "Bearer token"
	}
	return "仅本机回环"
}
