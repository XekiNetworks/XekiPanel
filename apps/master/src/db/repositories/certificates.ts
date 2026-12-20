import type { CertificateMethod, CertificateStatus, DnsProvider } from '@xekipanel/protocol';
import type { Database } from '../database.js';

export interface CertificateRow {
  id: string;
  name: string;
  domains_json: string;
  method: CertificateMethod;
  dns_provider: DnsProvider | null;
  credentials_json: string;
  node_id: string | null;
  status: CertificateStatus;
  cert_pem: string;
  key_pem: string;
  pending_json: string;
  auto_renew: number;
  issued_at: number | null;
  expires_at: number | null;
  last_error: string;
  created_at: number;
  updated_at: number;
}

export interface CertificateDeploymentRow {
  certificate_id: string;
  node_id: string;
  fingerprint: string;
  deployed_at: number;
}

export class CertificateRepository {
  constructor(private readonly db: Database) {}

  list(): CertificateRow[] {
    return this.db.all<CertificateRow>('SELECT * FROM certificates ORDER BY created_at DESC');
  }

  findById(id: string): CertificateRow | undefined {
    return this.db.get<CertificateRow>('SELECT * FROM certificates WHERE id = ?', [id]);
  }

  insert(row: CertificateRow): void {
    this.db.run(
      `INSERT INTO certificates
        (id, name, domains_json, method, dns_provider, credentials_json, node_id, status, cert_pem, key_pem,
         pending_json, auto_renew, issued_at, expires_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.name,
        row.domains_json,
        row.method,
        row.dns_provider,
        row.credentials_json,
        row.node_id,
        row.status,
        row.cert_pem,
        row.key_pem,
        row.pending_json,
        row.auto_renew,
        row.issued_at,
        row.expires_at,
        row.last_error,
        row.created_at,
        row.updated_at,
      ],
    );
  }

  update(row: CertificateRow): void {
    this.db.run(
      `UPDATE certificates SET name = ?, domains_json = ?, method = ?, dns_provider = ?, credentials_json = ?,
         node_id = ?, status = ?, cert_pem = ?, key_pem = ?, pending_json = ?, auto_renew = ?, issued_at = ?,
         expires_at = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      [
        row.name,
        row.domains_json,
        row.method,
        row.dns_provider,
        row.credentials_json,
        row.node_id,
        row.status,
        row.cert_pem,
        row.key_pem,
        row.pending_json,
        row.auto_renew,
        row.issued_at,
        row.expires_at,
        row.last_error,
        row.updated_at,
        row.id,
      ],
    );
  }

  delete(id: string): void {
    this.db.run('DELETE FROM certificates WHERE id = ?', [id]);
  }

  listDeployments(certificateId: string): CertificateDeploymentRow[] {
    return this.db.all<CertificateDeploymentRow>(
      'SELECT * FROM certificate_deployments WHERE certificate_id = ? ORDER BY deployed_at DESC',
      [certificateId],
    );
  }

  upsertDeployment(certificateId: string, nodeId: string, fingerprint: string, deployedAt: number): void {
    this.db.run(
      `INSERT INTO certificate_deployments (certificate_id, node_id, fingerprint, deployed_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(certificate_id, node_id) DO UPDATE SET fingerprint = excluded.fingerprint, deployed_at = excluded.deployed_at`,
      [certificateId, nodeId, fingerprint, deployedAt],
    );
  }
}
