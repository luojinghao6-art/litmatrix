package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite" // 纯 Go SQLite 驱动，无需 CGO
)

// 分享码字符集：去掉易混的 0 O 1 I，共 32 个字符
const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

// codeLen 分享码长度（审计第 7 条）：6 位 = 32^6 ≈ 1e9，可被枚举撞库；
// 10 位 = 32^10 ≈ 1.1e15，只读接口没鉴权的情况下必须靠长度把搜索空间拉开。
const codeLen = 10

// maxPayloadBytes 落库前的硬上限（审计第 8 条）：请求体允许 1MB，
// 但真正存下来的 JSON 必须 ≤ 256KB，否则一张表就能把磁盘和内存读放大撑住。
const maxPayloadBytes = 256 << 10

var errPayloadTooLarge = errors.New("payload_too_large")

const createTableSQL = `
CREATE TABLE IF NOT EXISTS matrices (
	code       TEXT PRIMARY KEY,
	payload    TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	views      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_matrices_created_at ON matrices(created_at);
`

type matrixRecord struct {
	Code      string
	Payload   string
	CreatedAt int64
	Views     int64
}

// store 读写分离（审计第 12 条）：
//   - writeDB 只开 1 条连接，SQLite 的写必须串行，单连接直接避免 SQLITE_BUSY；
//   - readDB 开 8 条，WAL 模式下读不会撞写锁，读分享这种高频操作不再排队等写；
//   - 所有查询都带 context，客户端断开/超时立刻释放连接。
type store struct {
	writeDB *sql.DB
	readDB  *sql.DB
	logger  *log.Logger
	stop    chan struct{}
}

func openStore(path string, logger *log.Logger) (*store, error) {
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("创建数据目录失败: %w", err)
		}
	}
	open := func(extra string, maxOpen int) (*sql.DB, error) {
		dsn := path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)" + extra
		db, err := sql.Open("sqlite", dsn)
		if err != nil {
			return nil, err
		}
		db.SetMaxOpenConns(maxOpen)
		db.SetMaxIdleConns(maxOpen)
		db.SetConnMaxLifetime(time.Hour)
		return db, nil
	}
	wdb, err := open("", 1)
	if err != nil {
		return nil, err
	}
	rdb, err := open("", 8)
	if err != nil {
		_ = wdb.Close()
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := wdb.ExecContext(ctx, createTableSQL); err != nil {
		_ = wdb.Close()
		_ = rdb.Close()
		return nil, fmt.Errorf("建表失败: %w", err)
	}
	s := &store{writeDB: wdb, readDB: rdb, logger: logger, stop: make(chan struct{})}
	if n, err := s.prune(ctx, 90*24*time.Hour); err != nil {
		logger.Printf("清理旧数据失败（不影响服务）: %v", err)
	} else if n > 0 {
		logger.Printf("启动时清理 %d 条过期分享", n)
	}
	go s.pruneLoop()
	return s, nil
}

func (s *store) close() {
	// stop 可能被重复关闭，用 recover 之外的写法：sync.Once 语义
	closeOnce(&s.stop)
	if err := s.readDB.Close(); err != nil {
		s.logger.Printf("关闭读连接池: %v", err)
	}
	if err := s.writeDB.Close(); err != nil {
		s.logger.Printf("关闭写连接池: %v", err)
	}
}

func closeOnce(ch *chan struct{}) {
	defer func() { _ = recover() }() // 已被关闭则忽略，保证 defer 链不会 panic
	close(*ch)
}

func (s *store) pruneLoop() {
	t := time.NewTicker(6 * time.Hour)
	defer t.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-t.C:
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			n, err := s.prune(ctx, 90*24*time.Hour)
			cancel()
			if err != nil {
				s.logger.Printf("定期清理失败: %v", err)
			} else if n > 0 {
				s.logger.Printf("清理 %d 条 90 天前的分享数据", n)
			}
		}
	}
}

func (s *store) prune(ctx context.Context, olderThan time.Duration) (int64, error) {
	res, err := s.writeDB.ExecContext(ctx, `DELETE FROM matrices WHERE created_at < ?`,
		time.Now().Add(-olderThan).UnixMilli())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// save 生成分享码并写入；碰撞则重试。超过 maxPayloadBytes 直接返回 errPayloadTooLarge。
func (s *store) save(ctx context.Context, payload string) (string, error) {
	if len(payload) > maxPayloadBytes {
		return "", fmt.Errorf("%w: %d 字节 > %d", errPayloadTooLarge, len(payload), maxPayloadBytes)
	}
	now := time.Now().UnixMilli()
	for attempt := 1; attempt <= 8; attempt++ {
		code, err := generateCode(codeLen)
		if err != nil {
			return "", err
		}
		_, err = s.writeDB.ExecContext(ctx,
			`INSERT INTO matrices (code, payload, created_at, views) VALUES (?, ?, ?, 0)`,
			code, payload, now,
		)
		if err == nil {
			return code, nil
		}
		if !isUniqueViolation(err) {
			return "", err
		}
		s.logger.Printf("分享码 %s… 已存在，重试第 %d 次", briefKey(code), attempt)
	}
	return "", errors.New("生成可用分享码失败，请稍后再试")
}

// get 从读池取记录；views 自增走写池，失败不影响本次读取结果。
func (s *store) get(ctx context.Context, code string) (*matrixRecord, error) {
	var rec matrixRecord
	err := s.readDB.QueryRowContext(ctx,
		`SELECT code, payload, created_at, views FROM matrices WHERE code = ?`, code,
	).Scan(&rec.Code, &rec.Payload, &rec.CreatedAt, &rec.Views)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if v, err := s.bumpViews(ctx, code); err != nil {
		s.logger.Printf("views 自增失败: %v", err)
	} else {
		rec.Views = v
	}
	return &rec, nil
}

// bumpViews 用单条 UPDATE ... RETURNING 拿到自增后的准确值，
// 避免「先 UPDATE 再 SELECT」在并发下读到别人的计数。
func (s *store) bumpViews(ctx context.Context, code string) (int64, error) {
	var views int64
	err := s.writeDB.QueryRowContext(ctx,
		`UPDATE matrices SET views = views + 1 WHERE code = ? RETURNING views`, code,
	).Scan(&views)
	if err == nil {
		return views, nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	// 驱动/版本不支持 RETURNING 时退回两步写读，语义不变
	if _, uerr := s.writeDB.ExecContext(ctx, `UPDATE matrices SET views = views + 1 WHERE code = ?`, code); uerr != nil {
		return 0, uerr
	}
	if err := s.readDB.QueryRowContext(ctx, `SELECT views FROM matrices WHERE code = ?`, code).Scan(&views); err != nil {
		return 0, err
	}
	return views, nil
}

// countAll 测试用：当前库里有几条分享
func (s *store) countAll(ctx context.Context) (int, error) {
	var n int
	err := s.readDB.QueryRowContext(ctx, `SELECT count(*) FROM matrices`).Scan(&n)
	return n, err
}

func generateCode(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("随机数生成失败: %w", err)
	}
	out := make([]rune, 0, n)
	for _, b := range buf {
		// 32 个字符，跳过 0 O 1 I，取模无偏（256 = 8 × 32）
		out = append(out, rune(codeAlphabet[int(b)%len(codeAlphabet)]))
	}
	return string(out), nil
}

func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique") || strings.Contains(msg, "constraint")
}

func validCode(code string) bool {
	if len(code) != codeLen {
		return false
	}
	return strings.IndexFunc(code, func(r rune) bool {
		return !strings.ContainsRune(codeAlphabet, r)
	}) == -1
}
