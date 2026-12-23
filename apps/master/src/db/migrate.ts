import type { Database } from './database.js';

const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE registration_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        group_name TEXT NOT NULL DEFAULT '',
        region TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        used_by_node_id TEXT,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE nodes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        hostname TEXT NOT NULL DEFAULT '',
        group_name TEXT NOT NULL DEFAULT '',
        region TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        secret_hash TEXT NOT NULL,
        system_info_json TEXT,
        status TEXT NOT NULL DEFAULT 'offline',
        agent_version TEXT,
        last_seen_at INTEGER,
        connected_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE telemetry_samples (
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        ts INTEGER NOT NULL,
        cpu_percent REAL NOT NULL,
        memory_percent REAL NOT NULL,
        memory_used_bytes REAL NOT NULL,
        disk_percent REAL NOT NULL,
        disk_read_bps REAL NOT NULL,
        disk_write_bps REAL NOT NULL,
        net_rx_bps REAL NOT NULL,
        net_tx_bps REAL NOT NULL,
        load1 REAL NOT NULL,
        load5 REAL NOT NULL,
        load15 REAL NOT NULL,
        PRIMARY KEY (node_id, ts)
      );
      CREATE INDEX idx_telemetry_samples_ts ON telemetry_samples(ts);

      CREATE TABLE telemetry_rollups (
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        bucket_ts INTEGER NOT NULL,
        sample_count INTEGER NOT NULL,
        cpu_percent REAL NOT NULL,
        memory_percent REAL NOT NULL,
        memory_used_bytes REAL NOT NULL,
        disk_percent REAL NOT NULL,
        disk_read_bps REAL NOT NULL,
        disk_write_bps REAL NOT NULL,
        net_rx_bps REAL NOT NULL,
        net_tx_bps REAL NOT NULL,
        load1 REAL NOT NULL,
        load5 REAL NOT NULL,
        load15 REAL NOT NULL,
        PRIMARY KEY (node_id, bucket_ts)
      );
      CREATE INDEX idx_telemetry_rollups_bucket_ts ON telemetry_rollups(bucket_ts);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE scheduled_tasks (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        cron_expr TEXT NOT NULL,
        script TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        timeout_seconds INTEGER NOT NULL DEFAULT 60,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_scheduled_tasks_node ON scheduled_tasks(node_id);
      CREATE INDEX idx_scheduled_tasks_due ON scheduled_tasks(enabled, next_run_at);

      CREATE TABLE task_executions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        exit_code INTEGER,
        started_at INTEGER NOT NULL,
        finished_at INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        output TEXT NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT '',
        truncated INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_task_executions_task ON task_executions(task_id, started_at DESC);
      CREATE INDEX idx_task_executions_node ON task_executions(node_id, started_at DESC);
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE sites (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        domains_json TEXT NOT NULL DEFAULT '[]',
        site_type TEXT NOT NULL,
        root TEXT NOT NULL DEFAULT '',
        upstream TEXT NOT NULL DEFAULT '',
        ssl INTEGER NOT NULL DEFAULT 0,
        certificate_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(node_id, name)
      );
      CREATE INDEX idx_sites_node ON sites(node_id);
      CREATE INDEX idx_sites_certificate ON sites(certificate_id);

      CREATE TABLE certificates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        domains_json TEXT NOT NULL DEFAULT '[]',
        method TEXT NOT NULL,
        dns_provider TEXT,
        credentials_json TEXT NOT NULL DEFAULT '{}',
        node_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        cert_pem TEXT NOT NULL DEFAULT '',
        key_pem TEXT NOT NULL DEFAULT '',
        pending_json TEXT NOT NULL DEFAULT '',
        auto_renew INTEGER NOT NULL DEFAULT 1,
        issued_at INTEGER,
        expires_at INTEGER,
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE certificate_deployments (
        certificate_id TEXT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL,
        deployed_at INTEGER NOT NULL,
        PRIMARY KEY (certificate_id, node_id)
      );

      CREATE TABLE database_instances (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        engine TEXT NOT NULL,
        kind TEXT NOT NULL,
        host TEXT NOT NULL DEFAULT '127.0.0.1',
        port INTEGER NOT NULL,
        username TEXT NOT NULL,
        password TEXT NOT NULL,
        database TEXT NOT NULL DEFAULT '',
        container_id TEXT,
        container_name TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(node_id, name)
      );
      CREATE INDEX idx_database_instances_node ON database_instances(node_id);

      CREATE TABLE node_apps (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        app_id TEXT NOT NULL,
        app_name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '',
        project_name TEXT NOT NULL,
        params_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(node_id, project_name)
      );
      CREATE INDEX idx_node_apps_node ON node_apps(node_id);
    `,
  },
  {
    version: 4,
    sql: `
      ALTER TABLE users ADD COLUMN totp_secret TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL DEFAULT '',
        username TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        node_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);
      CREATE INDEX idx_audit_logs_username ON audit_logs(username);

      CREATE TABLE alert_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        metric TEXT NOT NULL,
        operator TEXT NOT NULL,
        threshold REAL NOT NULL,
        for_seconds INTEGER NOT NULL DEFAULT 0,
        severity TEXT NOT NULL DEFAULT 'warning',
        node_ids_json TEXT NOT NULL DEFAULT '[]',
        channel_ids_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE alert_channels (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE alert_silences (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        starts_at INTEGER NOT NULL,
        ends_at INTEGER NOT NULL,
        rule_id TEXT,
        node_id TEXT,
        metric TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_alert_silences_window ON alert_silences(starts_at, ends_at);

      CREATE TABLE alert_events (
        id TEXT PRIMARY KEY,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        node_id TEXT NOT NULL,
        node_name TEXT NOT NULL,
        metric TEXT NOT NULL,
        operator TEXT NOT NULL,
        threshold REAL NOT NULL,
        value REAL NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL,
        message TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        resolved_at INTEGER,
        notified_at INTEGER,
        notify_error TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_alert_events_status ON alert_events(status, started_at DESC);
      CREATE INDEX idx_alert_events_started ON alert_events(started_at DESC);

      CREATE TABLE backup_repositories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        region TEXT NOT NULL,
        bucket TEXT NOT NULL,
        prefix TEXT NOT NULL DEFAULT '',
        access_key_id TEXT NOT NULL,
        secret_key TEXT NOT NULL,
        force_path_style INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE backup_records (
        id TEXT PRIMARY KEY,
        repository_id TEXT NOT NULL REFERENCES backup_repositories(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        node_id TEXT NOT NULL,
        node_name TEXT NOT NULL,
        source_path TEXT NOT NULL,
        object_key TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_backup_records_repo ON backup_records(repository_id, created_at DESC);
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE sites ADD COLUMN custom_config TEXT;
      ALTER TABLE sites ADD COLUMN custom_base_config TEXT NOT NULL DEFAULT '';
      ALTER TABLE sites ADD COLUMN config_revision INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sites ADD COLUMN config_conflict INTEGER NOT NULL DEFAULT 0;
    `,
  },
];

export function migrate(db: Database): void {
  const row = db.get<{ user_version: number }>('PRAGMA user_version');
  let current = row?.user_version ?? 0;
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
    current = migration.version;
  }
}
