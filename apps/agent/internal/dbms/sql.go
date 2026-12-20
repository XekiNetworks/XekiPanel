package dbms

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	mysqldriver "github.com/go-sql-driver/mysql"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/redis/go-redis/v9"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

type Connection struct {
	Engine   string `json:"engine"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
	Database string `json:"database"`
}

type TestResult struct {
	OK      bool              `json:"ok"`
	Version string            `json:"version"`
	Info    map[string]string `json:"info,omitempty"`
}

type DatabaseInfo struct {
	Name      string `json:"name"`
	SizeBytes *int64 `json:"sizeBytes"`
}

type DatabaseListResult struct {
	Items     []DatabaseInfo `json:"items"`
	Supported bool           `json:"supported"`
}

type User struct {
	Username string `json:"username"`
	Host     string `json:"host"`
}

type UserListResult struct {
	Items     []User `json:"items"`
	Supported bool   `json:"supported"`
}

type CreateUserRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Host     string `json:"host"`
	Database string `json:"database"`
}

type SetPasswordRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Host     string `json:"host"`
}

type DropUserRequest struct {
	Username string `json:"username"`
	Host     string `json:"host"`
}

var (
	connectionDatabasePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	mysqlUserPattern          = regexp.MustCompile(`^[A-Za-z0-9_]{1,32}$`)
	mysqlHostPattern          = regexp.MustCompile(`^[A-Za-z0-9.%_:-]{1,60}$`)
	pgUserPattern             = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,62}$`)
)

func dbErr(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := apperr.From(err); ok {
		return err
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return apperr.New("db_timeout", "数据库连接或操作超时")
	}
	return apperr.New("db_error", "数据库操作失败: "+truncate(err.Error(), 400))
}

func validateConnection(c Connection) error {
	switch c.Engine {
	case "mysql", "mariadb", "postgres", "redis":
	default:
		return apperr.New("invalid_params", "不支持的数据库引擎")
	}
	if c.Host == "" || strings.ContainsAny(c.Host, " \t\r\n/") {
		return apperr.New("invalid_params", "数据库主机地址无效")
	}
	if c.Port < 1 || c.Port > 65535 {
		return apperr.New("invalid_params", "数据库端口无效")
	}
	if (c.Engine != "redis" && c.Username == "") || len(c.Username) > 128 || strings.ContainsAny(c.Username, "\x00\r\n") {
		return apperr.New("invalid_params", "数据库用户名无效")
	}
	if len(c.Password) > 512 || strings.ContainsRune(c.Password, 0) {
		return apperr.New("invalid_params", "数据库密码无效")
	}
	if c.Database != "" && !connectionDatabasePattern.MatchString(c.Database) {
		return apperr.New("invalid_params", "数据库名称无效")
	}
	return nil
}

func openSQL(c Connection, dbName string) (*sql.DB, error) {
	var driver, dsn string
	switch c.Engine {
	case "mysql", "mariadb":
		cfg := mysqldriver.NewConfig()
		cfg.User = c.Username
		cfg.Passwd = c.Password
		cfg.Net = "tcp"
		cfg.Addr = net.JoinHostPort(c.Host, strconv.Itoa(c.Port))
		cfg.DBName = dbName
		cfg.Timeout = 8 * time.Second
		cfg.ReadTimeout = 60 * time.Second
		cfg.WriteTimeout = 60 * time.Second
		driver, dsn = "mysql", cfg.FormatDSN()
	case "postgres":
		u := &url.URL{
			Scheme: "postgres",
			User:   url.UserPassword(c.Username, c.Password),
			Host:   net.JoinHostPort(c.Host, strconv.Itoa(c.Port)),
		}
		if dbName != "" {
			u.Path = "/" + dbName
		}
		q := u.Query()
		q.Set("sslmode", "disable")
		q.Set("connect_timeout", "8")
		q.Set("application_name", "xekipanel")
		u.RawQuery = q.Encode()
		driver, dsn = "pgx", u.String()
	default:
		return nil, apperr.New("unsupported", "该数据库引擎不支持 SQL 管理")
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		return nil, dbErr(err)
	}
	db.SetMaxOpenConns(2)
	db.SetConnMaxLifetime(time.Minute)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, dbErr(err)
	}
	return db, nil
}

func adminDatabase(c Connection) string {
	if c.Database != "" {
		return c.Database
	}
	if c.Engine == "postgres" {
		return "postgres"
	}
	return ""
}

func redisClient(c Connection) *redis.Client {
	return redis.NewClient(&redis.Options{
		Addr:         net.JoinHostPort(c.Host, strconv.Itoa(c.Port)),
		Password:     c.Password,
		DialTimeout:  6 * time.Second,
		ReadTimeout:  8 * time.Second,
		WriteTimeout: 8 * time.Second,
	})
}

func (m *Manager) Test(c Connection) (TestResult, error) {
	if err := m.enabled(); err != nil {
		return TestResult{}, err
	}
	if err := validateConnection(c); err != nil {
		return TestResult{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	switch c.Engine {
	case "redis":
		client := redisClient(c)
		defer client.Close()
		if err := client.Ping(ctx).Err(); err != nil {
			return TestResult{}, dbErr(err)
		}
		infoMap := map[string]string{}
		if raw, err := client.Info(ctx, "server", "clients", "memory").Result(); err == nil {
			for _, line := range strings.Split(raw, "\n") {
				line = strings.TrimSpace(line)
				if line == "" || strings.HasPrefix(line, "#") {
					continue
				}
				if idx := strings.IndexByte(line, ':'); idx > 0 {
					infoMap[line[:idx]] = line[idx+1:]
				}
			}
		}
		version := infoMap["redis_version"]
		if version == "" {
			version = "Redis"
		}
		subset := map[string]string{}
		for _, key := range []string{"redis_version", "os", "connected_clients", "used_memory_human"} {
			if value, ok := infoMap[key]; ok {
				subset[key] = value
			}
		}
		return TestResult{OK: true, Version: version, Info: subset}, nil
	case "mysql", "mariadb":
		db, err := openSQL(c, "")
		if err != nil {
			return TestResult{}, err
		}
		defer db.Close()
		var version string
		if err := db.QueryRowContext(ctx, "SELECT VERSION()").Scan(&version); err != nil {
			return TestResult{}, dbErr(err)
		}
		info := map[string]string{}
		var charset string
		if err := db.QueryRowContext(ctx, "SELECT @@character_set_server").Scan(&charset); err == nil {
			info["characterSet"] = charset
		}
		return TestResult{OK: true, Version: version, Info: info}, nil
	default:
		db, err := openSQL(c, adminDatabase(c))
		if err != nil {
			return TestResult{}, err
		}
		defer db.Close()
		var version string
		if err := db.QueryRowContext(ctx, "SELECT version()").Scan(&version); err != nil {
			return TestResult{}, dbErr(err)
		}
		return TestResult{OK: true, Version: version}, nil
	}
}

func mysqlIdentifier(name string) string { return "`" + name + "`" }
func pgIdentifier(name string) string    { return `"` + name + `"` }

func mysqlLiteral(value string) string {
	value = strings.ReplaceAll(value, `\`, `\\`)
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}

func pgLiteral(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}

func validateIdentifier(name string) error {
	if !identifierPattern.MatchString(name) {
		return apperr.New("invalid_params", "数据库名称仅允许字母、数字和下划线，且不能以数字开头")
	}
	return nil
}

func validatePassword(password string) error {
	if len(password) < 6 || len(password) > 128 {
		return apperr.New("invalid_params", "用户密码长度需在 6-128 之间")
	}
	for _, r := range password {
		if r < 0x21 || r > 0x7e {
			return apperr.New("invalid_params", "用户密码仅允许可见 ASCII 字符")
		}
	}
	return nil
}

var systemDatabases = map[string]map[string]bool{
	"mysql":    {"mysql": true, "information_schema": true, "performance_schema": true, "sys": true},
	"mariadb":  {"mysql": true, "information_schema": true, "performance_schema": true, "sys": true},
	"postgres": {"postgres": true, "template0": true, "template1": true},
}

func protectedUser(username string) bool {
	lower := strings.ToLower(username)
	switch lower {
	case "root", "postgres", "mysql.sys", "mysql.session", "mysql.infoschema", "mariadb.sys", "mariadb.session", "healthcheck", "debian-sys-maint":
		return true
	}
	return strings.HasPrefix(lower, "pg_")
}

func (m *Manager) ListDatabases(c Connection) (DatabaseListResult, error) {
	if err := m.enabled(); err != nil {
		return DatabaseListResult{}, err
	}
	if err := validateConnection(c); err != nil {
		return DatabaseListResult{}, err
	}
	if c.Engine == "redis" {
		return DatabaseListResult{Items: []DatabaseInfo{}, Supported: false}, nil
	}
	db, err := openSQL(c, adminDatabase(c))
	if err != nil {
		return DatabaseListResult{}, err
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	items := []DatabaseInfo{}
	if c.Engine == "postgres" {
		rows, err := db.QueryContext(ctx, "SELECT datname, pg_database_size(datname)::bigint FROM pg_database WHERE datistemplate = false AND datallowconn = true ORDER BY datname")
		if err != nil {
			return DatabaseListResult{}, dbErr(err)
		}
		defer rows.Close()
		for rows.Next() {
			var item DatabaseInfo
			var size sql.NullInt64
			if err := rows.Scan(&item.Name, &size); err != nil {
				return DatabaseListResult{}, dbErr(err)
			}
			if size.Valid {
				v := size.Int64
				item.SizeBytes = &v
			}
			items = append(items, item)
		}
		if err := rows.Err(); err != nil {
			return DatabaseListResult{}, dbErr(err)
		}
		return DatabaseListResult{Items: items, Supported: true}, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT s.SCHEMA_NAME, COALESCE(SUM(t.DATA_LENGTH + t.INDEX_LENGTH), 0)
		FROM information_schema.SCHEMATA s
		LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
		GROUP BY s.SCHEMA_NAME ORDER BY s.SCHEMA_NAME`)
	if err != nil {
		return DatabaseListResult{}, dbErr(err)
	}
	defer rows.Close()
	for rows.Next() {
		var item DatabaseInfo
		var size sql.NullInt64
		if err := rows.Scan(&item.Name, &size); err != nil {
			return DatabaseListResult{}, dbErr(err)
		}
		if size.Valid {
			v := size.Int64
			item.SizeBytes = &v
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return DatabaseListResult{}, dbErr(err)
	}
	return DatabaseListResult{Items: items, Supported: true}, nil
}

func (m *Manager) CreateDatabase(c Connection, name string) error {
	if err := m.enabled(); err != nil {
		return err
	}
	if err := validateConnection(c); err != nil {
		return err
	}
	if err := validateIdentifier(name); err != nil {
		return err
	}
	if c.Engine == "redis" {
		return apperr.New("unsupported", "Redis 实例不支持创建数据库")
	}
	db, err := openSQL(c, adminDatabase(c))
	if err != nil {
		return err
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	var statement string
	if c.Engine == "postgres" {
		statement = "CREATE DATABASE " + pgIdentifier(name)
	} else {
		statement = "CREATE DATABASE " + mysqlIdentifier(name) + " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
	}
	if _, err := db.ExecContext(ctx, statement); err != nil {
		return dbErr(err)
	}
	return nil
}

func (m *Manager) DropDatabase(c Connection, name string) error {
	if err := m.enabled(); err != nil {
		return err
	}
	if err := validateConnection(c); err != nil {
		return err
	}
	if err := validateIdentifier(name); err != nil {
		return err
	}
	if c.Engine == "redis" {
		return apperr.New("unsupported", "Redis 实例不支持删除数据库")
	}
	if systemDatabases[c.Engine][strings.ToLower(name)] {
		return apperr.New("permission_denied", "不能删除系统数据库")
	}
	db, err := openSQL(c, adminDatabase(c))
	if err != nil {
		return err
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	statement := "DROP DATABASE " + mysqlIdentifier(name)
	if c.Engine == "postgres" {
		statement = "DROP DATABASE " + pgIdentifier(name)
	}
	if _, err := db.ExecContext(ctx, statement); err != nil {
		return dbErr(err)
	}
	return nil
}

func (m *Manager) ListUsers(c Connection) (UserListResult, error) {
	if err := m.enabled(); err != nil {
		return UserListResult{}, err
	}
	if err := validateConnection(c); err != nil {
		return UserListResult{}, err
	}
	if c.Engine == "redis" {
		return UserListResult{Items: []User{}, Supported: false}, nil
	}
	db, err := openSQL(c, adminDatabase(c))
	if err != nil {
		return UserListResult{}, err
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	items := []User{}
	if c.Engine == "postgres" {
		rows, err := db.QueryContext(ctx, `SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname NOT LIKE 'pg\_%' AND rolname <> 'postgres' ORDER BY rolname`)
		if err != nil {
			return UserListResult{}, dbErr(err)
		}
		defer rows.Close()
		for rows.Next() {
			var username string
			if err := rows.Scan(&username); err != nil {
				return UserListResult{}, dbErr(err)
			}
			items = append(items, User{Username: username, Host: ""})
		}
		if err := rows.Err(); err != nil {
			return UserListResult{}, dbErr(err)
		}
		return UserListResult{Items: items, Supported: true}, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT user, host FROM mysql.user
		WHERE user NOT IN ('root','mysql.sys','mysql.session','mysql.infoschema','mariadb.sys','mariadb.session','healthcheck','debian-sys-maint')
		ORDER BY user, host`)
	if err != nil {
		return UserListResult{}, dbErr(err)
	}
	defer rows.Close()
	for rows.Next() {
		var item User
		if err := rows.Scan(&item.Username, &item.Host); err != nil {
			return UserListResult{}, dbErr(err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return UserListResult{}, dbErr(err)
	}
	return UserListResult{Items: items, Supported: true}, nil
}

func mysqlHostOrDefault(host string) (string, error) {
	host = strings.TrimSpace(host)
	if host == "" {
		host = "%"
	}
	if !mysqlHostPattern.MatchString(host) {
		return "", apperr.New("invalid_params", "用户主机范围格式无效")
	}
	return host, nil
}

func (m *Manager) CreateUser(c Connection, req CreateUserRequest) error {
	if err := m.enabled(); err != nil {
		return err
	}
	if err := validateConnection(c); err != nil {
		return err
	}
	if c.Engine == "redis" {
		return apperr.New("unsupported", "Redis 实例不支持用户管理")
	}
	if err := validatePassword(req.Password); err != nil {
		return err
	}
	if protectedUser(req.Username) {
		return apperr.New("permission_denied", "不能创建或修改系统账户")
	}
	if err := validateIdentifier(req.Database); err != nil {
		return apperr.New("invalid_params", "请选择有效的目标数据库")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	if c.Engine == "postgres" {
		if !pgUserPattern.MatchString(req.Username) {
			return apperr.New("invalid_params", "PostgreSQL 用户名仅允许字母、数字和下划线，且不能以数字开头")
		}
		admin, err := openSQL(c, adminDatabase(c))
		if err != nil {
			return err
		}
		defer admin.Close()
		role := pgIdentifier(req.Username)
		if _, err := admin.ExecContext(ctx, "CREATE ROLE "+role+" LOGIN PASSWORD "+pgLiteral(req.Password)); err != nil {
			return dbErr(err)
		}
		cleanup := func() {
			_, _ = admin.ExecContext(context.Background(), "DROP ROLE IF EXISTS "+role)
		}
		if _, err := admin.ExecContext(ctx, "GRANT ALL PRIVILEGES ON DATABASE "+pgIdentifier(req.Database)+" TO "+role); err != nil {
			cleanup()
			return dbErr(err)
		}
		target, err := openSQL(c, req.Database)
		if err != nil {
			cleanup()
			return err
		}
		defer target.Close()
		for _, statement := range []string{
			"GRANT ALL ON SCHEMA public TO " + role,
			"GRANT ALL ON ALL TABLES IN SCHEMA public TO " + role,
			"GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO " + role,
			"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO " + role,
			"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO " + role,
		} {
			if _, err := target.ExecContext(ctx, statement); err != nil {
				cleanup()
				return dbErr(err)
			}
		}
		return nil
	}
	if !mysqlUserPattern.MatchString(req.Username) {
		return apperr.New("invalid_params", "MySQL 用户名仅允许字母、数字和下划线，长度 1-32")
	}
	host, err := mysqlHostOrDefault(req.Host)
	if err != nil {
		return err
	}
	db, err := openSQL(c, adminDatabase(c))
	if err != nil {
		return err
	}
	defer db.Close()
	account := mysqlLiteral(req.Username) + "@" + mysqlLiteral(host)
	if _, err := db.ExecContext(ctx, "CREATE USER "+account+" IDENTIFIED BY "+mysqlLiteral(req.Password)); err != nil {
		return dbErr(err)
	}
	if _, err := db.ExecContext(ctx, "GRANT ALL PRIVILEGES ON "+mysqlIdentifier(req.Database)+".* TO "+account); err != nil {
		_, _ = db.ExecContext(context.Background(), "DROP USER "+account)
		return dbErr(err)
	}
	return nil
}

func (m *Manager) SetUserPassword(c Connection, req SetPasswordRequest) error {
	if err := m.enabled(); err != nil {
		return err
	}
	if err := validateConnection(c); err != nil {
		return err
	}
	if c.Engine == "redis" {
		return apperr.New("unsupported", "Redis 实例不支持用户管理")
	}
	if err := validatePassword(req.Password); err != nil {
		return err
	}
	if protectedUser(req.Username) {
		return apperr.New("permission_denied", "不能修改系统账户密码")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	db, err := openSQL(c, adminDatabase(c))
	if err != nil {
		return err
	}
	defer db.Close()
	if c.Engine == "postgres" {
		if !pgUserPattern.MatchString(req.Username) {
			return apperr.New("invalid_params", "用户名格式无效")
		}
		if _, err := db.ExecContext(ctx, "ALTER ROLE "+pgIdentifier(req.Username)+" WITH PASSWORD "+pgLiteral(req.Password)); err != nil {
			return dbErr(err)
		}
		return nil
	}
	if !mysqlUserPattern.MatchString(req.Username) {
		return apperr.New("invalid_params", "用户名格式无效")
	}
	host, err := mysqlHostOrDefault(req.Host)
	if err != nil {
		return err
	}
	account := mysqlLiteral(req.Username) + "@" + mysqlLiteral(host)
	if _, err := db.ExecContext(ctx, "ALTER USER "+account+" IDENTIFIED BY "+mysqlLiteral(req.Password)); err != nil {
		return dbErr(err)
	}
	return nil
}

func (m *Manager) DropUser(c Connection, req DropUserRequest) error {
	if err := m.enabled(); err != nil {
		return err
	}
	if err := validateConnection(c); err != nil {
		return err
	}
	if c.Engine == "redis" {
		return apperr.New("unsupported", "Redis 实例不支持用户管理")
	}
	if protectedUser(req.Username) {
		return apperr.New("permission_denied", "不能删除系统账户")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if c.Engine == "postgres" {
		if !pgUserPattern.MatchString(req.Username) {
			return apperr.New("invalid_params", "用户名格式无效")
		}
		databases, err := m.ListDatabases(c)
		if err != nil {
			return err
		}
		role := pgIdentifier(req.Username)
		for _, item := range databases.Items {
			db, openErr := openSQL(c, item.Name)
			if openErr != nil {
				continue
			}
			dropCtx, dropCancel := context.WithTimeout(context.Background(), 8*time.Second)
			_, _ = db.ExecContext(dropCtx, "DROP OWNED BY "+role+" CASCADE")
			dropCancel()
			_ = db.Close()
		}
		admin, err := openSQL(c, adminDatabase(c))
		if err != nil {
			return err
		}
		defer admin.Close()
		if _, err := admin.ExecContext(ctx, "DROP ROLE "+role); err != nil {
			return dbErr(err)
		}
		return nil
	}
	if !mysqlUserPattern.MatchString(req.Username) {
		return apperr.New("invalid_params", "用户名格式无效")
	}
	host, err := mysqlHostOrDefault(req.Host)
	if err != nil {
		return err
	}
	db, err := openSQL(c, adminDatabase(c))
	if err != nil {
		return err
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, "DROP USER "+mysqlLiteral(req.Username)+"@"+mysqlLiteral(host)); err != nil {
		return dbErr(err)
	}
	return nil
}
