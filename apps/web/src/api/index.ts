import type {
  CreateRegistrationTokenInput,
  CreateTaskRequest,
  DockerComposeActionRequest,
  DockerComposeActionResult,
  DockerComposeDeployRequest,
  DockerComposeListResult,
  DockerContainer,
  DockerContainerCreateRequest,
  DockerContainerListResult,
  DockerContainerRemoveRequest,
  DockerImageListResult,
  DockerImagePullRequest,
  DockerImageRemoveRequest,
  DockerNetworkCreateRequest,
  DockerNetworkListResult,
  DockerNetworkRemoveRequest,
  DockerVolumeCreateRequest,
  DockerVolumeListResult,
  DockerVolumeRemoveRequest,
  FileArchiveFormat,
  FileArchiveResult,
  FileChmodRequest,
  FileChownRequest,
  FileCompressBatchRequest,
  FileCompressRequest,
  FileDownloadTicket,
  FileEntry,
  FileExtractRequest,
  FileExtractResult,
  FileListResult,
  FileMeta,
  FileReadResult,
  FileRenameRequest,
  FileWriteResult,
  LoginInput,
  NodeView,
  PortListResult,
  ProcessListResult,
  RegistrationTokenCreated,
  ScheduledTask,
  TaskExecution,
  TelemetryHistoryRange,
  TelemetryUpdate,
  TrashEntry,
  TrashListResult,
  UpdateNodeInput,
  UpdateTaskRequest,
  UserView,
  CreateUserRequest,
  UpdateUserRequest,
  TotpSetupResult,
  AuditLog,
  AlertRule,
  AlertRuleInput,
  AlertChannel,
  AlertChannelInput,
  AlertSilence,
  AlertSilenceInput,
  AlertEvent,
  AlertStatus,
  FirewallStatus,
  FirewallRuleInput,
  SshStatus,
  SshHardening,
  SshApplyResult,
  ServicesOverview,
  ServiceActionRequest,
  ServiceActionResult,
  ServiceRunlevelsRequest,
  ServiceRunlevelsResult,
  CustomServiceDefinition,
  CustomServiceResult,
  CustomServiceLogs,
  BatchExecuteRequest,
  BatchDistributeRequest,
  BatchExecuteResult,
  BackupRepository,
  BackupRepositoryInput,
  BackupRecord,
  CreateBackupRequest,
  BackupRepositoryTest,
  UpdateAgentResult,
} from '@xekipanel/protocol';
import type {
  AppCatalogResponse,
  Certificate,
  CertificateDeployment,
  CertificateDetail,
  CreateCertificateRequest,
  CreateDatabaseUserRequest,
  CreateDockerDatabaseRequest,
  CreateExternalDatabaseRequest,
  CreateSiteRequest,
  DatabaseBackup,
  DatabaseBackupListResult,
  DatabaseConnectionTest,
  DatabaseInstanceView,
  DatabaseListResult,
  DatabaseUserListResult,
  DropDatabaseUserRequest,
  InstallAppRequest,
  InstalledApp,
  InstalledAppsResult,
  ResetSiteConfigRequest,
  SaveSiteConfigRequest,
  SetDatabaseUserPasswordRequest,
  Site,
  SiteActionResult,
  SiteConfigView,
  SiteRuntime,
  UploadCertificateRequest,
} from '@xekipanel/protocol';
import { ApiError, apiRequest, getStoredToken, notifyUnauthorized } from './http';

export interface LoginResponse {
  token: string;
  user: UserView;
  expiresAt: number;
}

export interface NodeDetailResponse {
  node: NodeView;
  telemetry: TelemetryUpdate | null;
}

export interface TelemetryHistoryResponse {
  range: TelemetryHistoryRange;
  from: number;
  to: number;
  points: import('@xekipanel/protocol').TelemetryPoint[];
}

export interface MetaResponse {
  version: string;
  alertsEnabled: boolean;
}

export interface AuditLogQuery {
  limit?: number;
  offset?: number;
  username?: string;
  method?: string;
  nodeId?: string;
}

export interface AlertEventQuery {
  limit?: number;
  offset?: number;
  status?: 'firing' | 'resolved';
}

const enc = encodeURIComponent;
// Keep client timeouts slightly above the Master's 30-minute heavy-operation RPC timeout.
const LONG_FILE_TIMEOUT_MS = 31 * 60_000;

function nodeBase(nodeId: string): string {
  return `/api/nodes/${enc(nodeId)}`;
}

export const api = {
  login(input: LoginInput) {
    return apiRequest<LoginResponse>('/api/auth/login', { method: 'POST', body: input, auth: false });
  },
  me() {
    return apiRequest<{ user: UserView }>('/api/auth/me');
  },
  listNodes() {
    return apiRequest<{ nodes: NodeView[] }>('/api/nodes');
  },
  createRegistrationToken(input: CreateRegistrationTokenInput) {
    return apiRequest<RegistrationTokenCreated>('/api/nodes/registration-tokens', { method: 'POST', body: input });
  },
  getNode(nodeId: string) {
    return apiRequest<NodeDetailResponse>(nodeBase(nodeId));
  },
  updateNode(nodeId: string, input: UpdateNodeInput) {
    return apiRequest<{ node: NodeView }>(nodeBase(nodeId), { method: 'PATCH', body: input });
  },
  deleteNode(nodeId: string) {
    return apiRequest<{ ok: true }>(nodeBase(nodeId), { method: 'DELETE' });
  },
  getTelemetryHistory(nodeId: string, range: TelemetryHistoryRange) {
    return apiRequest<TelemetryHistoryResponse>(`${nodeBase(nodeId)}/telemetry/history?range=${enc(range)}`);
  },
  listProcesses(nodeId: string, query: string, limit = 50) {
    const params = new URLSearchParams({ query, limit: String(limit) });
    return apiRequest<ProcessListResult>(`${nodeBase(nodeId)}/processes?${params.toString()}`);
  },
  killProcess(nodeId: string, pid: number, signal: 'SIGTERM' | 'SIGKILL' | 'SIGINT' | 'SIGHUP') {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/processes/kill`, {
      method: 'POST',
      body: { pid, signal },
    });
  },
  listPorts(nodeId: string) {
    return apiRequest<PortListResult>(`${nodeBase(nodeId)}/ports`);
  },

  // Files
  getFilesMeta(nodeId: string) {
    return apiRequest<FileMeta>(`${nodeBase(nodeId)}/files/meta`);
  },
  listFiles(nodeId: string, path: string) {
    return apiRequest<FileListResult>(`${nodeBase(nodeId)}/files/list?path=${enc(path)}`);
  },
  mkdir(nodeId: string, path: string) {
    return apiRequest<FileEntry>(`${nodeBase(nodeId)}/files/mkdir`, { method: 'POST', body: { path } });
  },
  createFile(nodeId: string, path: string) {
    return apiRequest<FileEntry>(`${nodeBase(nodeId)}/files/create`, { method: 'POST', body: { path } });
  },
  renameFile(nodeId: string, input: FileRenameRequest) {
    return apiRequest<FileEntry>(`${nodeBase(nodeId)}/files/rename`, { method: 'POST', body: input });
  },
  deleteFile(nodeId: string, path: string) {
    return apiRequest<TrashEntry>(`${nodeBase(nodeId)}/files/delete`, {
      method: 'POST',
      body: { path },
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  chmodFile(nodeId: string, input: FileChmodRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/files/chmod`, {
      method: 'POST',
      body: input,
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  chownFile(nodeId: string, input: FileChownRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/files/chown`, {
      method: 'POST',
      body: input,
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  readFile(nodeId: string, path: string) {
    return apiRequest<FileReadResult>(`${nodeBase(nodeId)}/files/read?path=${enc(path)}`);
  },
  writeFile(nodeId: string, path: string, content: string, expectedMtimeMs?: number) {
    return apiRequest<FileWriteResult>(`${nodeBase(nodeId)}/files/write`, {
      method: 'POST',
      body: { path, content, ...(expectedMtimeMs !== undefined ? { expectedMtimeMs } : {}) },
      timeoutMs: 45_000,
    });
  },
  compressFile(nodeId: string, path: string, format: FileArchiveFormat, destination: string) {
    return apiRequest<FileArchiveResult>(`${nodeBase(nodeId)}/files/compress`, {
      method: 'POST',
      body: { path, format, destination },
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  compressFiles(nodeId: string, input: FileCompressBatchRequest) {
    return apiRequest<FileArchiveResult>(`${nodeBase(nodeId)}/files/compress-batch`, {
      method: 'POST',
      body: input,
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  extractFile(nodeId: string, input: FileExtractRequest) {
    return apiRequest<FileExtractResult>(`${nodeBase(nodeId)}/files/extract`, {
      method: 'POST',
      body: input,
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  listTrash(nodeId: string) {
    return apiRequest<TrashListResult>(`${nodeBase(nodeId)}/files/trash`);
  },
  restoreTrash(nodeId: string, id: string, overwrite = false) {
    return apiRequest<FileEntry>(`${nodeBase(nodeId)}/files/trash/restore`, {
      method: 'POST',
      body: { id, overwrite },
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  deleteTrash(nodeId: string, id: string) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/files/trash/delete`, {
      method: 'POST',
      body: { id },
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  emptyTrash(nodeId: string) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/files/trash/empty`, {
      method: 'POST',
      body: {},
      timeoutMs: LONG_FILE_TIMEOUT_MS,
    });
  },
  createDownloadTicket(nodeId: string, path: string) {
    return apiRequest<FileDownloadTicket>(`${nodeBase(nodeId)}/files/download-ticket`, {
      method: 'POST',
      body: { path },
    });
  },

  // Docker
  listDockerContainers(nodeId: string) {
    return apiRequest<DockerContainerListResult>(`${nodeBase(nodeId)}/docker/containers`, { timeoutMs: 40_000 });
  },
  createDockerContainer(nodeId: string, input: DockerContainerCreateRequest) {
    return apiRequest<{ id: string }>(`${nodeBase(nodeId)}/docker/containers`, {
      method: 'POST',
      body: input,
      timeoutMs: 60_000,
    });
  },
  dockerContainerAction(nodeId: string, id: string, action: 'start' | 'stop' | 'restart' | 'recreate') {
    return apiRequest<{ ok?: true; id?: string }>(`${nodeBase(nodeId)}/docker/containers/action`, {
      method: 'POST',
      body: { id, action },
      timeoutMs: action === 'recreate' ? 90_000 : 40_000,
    });
  },
  removeDockerContainer(nodeId: string, input: DockerContainerRemoveRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/docker/containers/remove`, {
      method: 'POST',
      body: input,
      timeoutMs: 40_000,
    });
  },
  listDockerImages(nodeId: string) {
    return apiRequest<DockerImageListResult>(`${nodeBase(nodeId)}/docker/images`);
  },
  pullDockerImage(nodeId: string, input: DockerImagePullRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/docker/images/pull`, {
      method: 'POST',
      body: input,
      timeoutMs: 610_000,
    });
  },
  removeDockerImage(nodeId: string, input: DockerImageRemoveRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/docker/images/remove`, {
      method: 'POST',
      body: input,
      timeoutMs: 45_000,
    });
  },
  listDockerNetworks(nodeId: string) {
    return apiRequest<DockerNetworkListResult>(`${nodeBase(nodeId)}/docker/networks`);
  },
  createDockerNetwork(nodeId: string, input: DockerNetworkCreateRequest) {
    return apiRequest<{ id: string }>(`${nodeBase(nodeId)}/docker/networks`, { method: 'POST', body: input });
  },
  removeDockerNetwork(nodeId: string, input: DockerNetworkRemoveRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/docker/networks/remove`, { method: 'POST', body: input });
  },
  listDockerVolumes(nodeId: string) {
    return apiRequest<DockerVolumeListResult>(`${nodeBase(nodeId)}/docker/volumes`);
  },
  createDockerVolume(nodeId: string, input: DockerVolumeCreateRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/docker/volumes`, { method: 'POST', body: input });
  },
  removeDockerVolume(nodeId: string, input: DockerVolumeRemoveRequest) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/docker/volumes/remove`, { method: 'POST', body: input });
  },
  listComposeProjects(nodeId: string) {
    return apiRequest<DockerComposeListResult>(`${nodeBase(nodeId)}/docker/compose`);
  },
  readCompose(nodeId: string, name: string) {
    return apiRequest<{ name: string; content: string }>(`${nodeBase(nodeId)}/docker/compose/read`, {
      method: 'POST',
      body: { name },
    });
  },
  deployCompose(nodeId: string, input: DockerComposeDeployRequest) {
    return apiRequest<DockerComposeActionResult>(`${nodeBase(nodeId)}/docker/compose/deploy`, {
      method: 'POST',
      body: input,
      timeoutMs: 360_000,
    });
  },
  composeAction(nodeId: string, action: 'up' | 'stop' | 'down', input: DockerComposeActionRequest) {
    return apiRequest<DockerComposeActionResult>(`${nodeBase(nodeId)}/docker/compose/${action}`, {
      method: 'POST',
      body: input,
      timeoutMs: 360_000,
    });
  },

  // Scheduled tasks
  listTasks(nodeId: string) {
    return apiRequest<{ tasks: ScheduledTask[] }>(`${nodeBase(nodeId)}/tasks`);
  },
  createTask(nodeId: string, input: CreateTaskRequest) {
    return apiRequest<{ task: ScheduledTask }>(`${nodeBase(nodeId)}/tasks`, { method: 'POST', body: input });
  },
  updateTask(taskId: string, input: UpdateTaskRequest) {
    return apiRequest<{ task: ScheduledTask }>(`/api/tasks/${enc(taskId)}`, { method: 'PATCH', body: input });
  },
  deleteTask(taskId: string) {
    return apiRequest<{ ok: true }>(`/api/tasks/${enc(taskId)}`, { method: 'DELETE' });
  },
  runTask(taskId: string, timeoutSeconds: number) {
    return apiRequest<{ execution: TaskExecution }>(`/api/tasks/${enc(taskId)}/run`, {
      method: 'POST',
      timeoutMs: (timeoutSeconds + 25) * 1000,
    });
  },
  listTaskExecutions(taskId: string, limit = 50) {
    return apiRequest<{ executions: TaskExecution[] }>(`/api/tasks/${enc(taskId)}/executions?limit=${limit}`);
  },

  // Sites
  getSiteRuntime(nodeId: string) {
    return apiRequest<{ runtime: SiteRuntime }>(`${nodeBase(nodeId)}/sites/runtime`);
  },
  installSiteRuntime(nodeId: string) {
    return apiRequest<SiteActionResult>(`${nodeBase(nodeId)}/sites/runtime/install`, { method: 'POST', body: {}, timeoutMs: 16 * 60_000 });
  },
  reloadSiteRuntime(nodeId: string) {
    return apiRequest<SiteActionResult>(`${nodeBase(nodeId)}/sites/runtime/reload`, { method: 'POST', body: {}, timeoutMs: 45_000 });
  },
  removeSiteRuntime(nodeId: string) {
    return apiRequest<SiteActionResult>(`${nodeBase(nodeId)}/sites/runtime/remove`, {
      method: 'POST',
      body: {},
      timeoutMs: 3 * 60_000,
    });
  },
  listSites(nodeId: string) {
    return apiRequest<{ sites: Site[] }>(`${nodeBase(nodeId)}/sites`);
  },
  createSite(nodeId: string, input: CreateSiteRequest) {
    return apiRequest<{ site: Site }>(`${nodeBase(nodeId)}/sites`, { method: 'POST', body: input, timeoutMs: 60_000 });
  },
  updateSite(siteId: string, input: CreateSiteRequest) {
    return apiRequest<{ site: Site }>(`/api/sites/${enc(siteId)}`, { method: 'PUT', body: input, timeoutMs: 60_000 });
  },
  applySite(siteId: string) {
    return apiRequest<{ site: Site }>(`/api/sites/${enc(siteId)}/apply`, { method: 'POST', body: {}, timeoutMs: 60_000 });
  },
  getSiteConfig(siteId: string) {
    return apiRequest<{ config: SiteConfigView }>(`/api/sites/${enc(siteId)}/config`, { timeoutMs: 30_000 });
  },
  saveSiteConfig(siteId: string, input: SaveSiteConfigRequest) {
    return apiRequest<{ site: Site }>(`/api/sites/${enc(siteId)}/config`, {
      method: 'PUT',
      body: input,
      timeoutMs: 60_000,
    });
  },
  resetSiteConfig(siteId: string, input: ResetSiteConfigRequest) {
    return apiRequest<{ site: Site }>(`/api/sites/${enc(siteId)}/config/reset`, {
      method: 'POST',
      body: input,
      timeoutMs: 60_000,
    });
  },
  toggleSite(siteId: string, enabled: boolean) {
    return apiRequest<{ site: Site }>(`/api/sites/${enc(siteId)}/toggle`, { method: 'POST', body: { enabled }, timeoutMs: 60_000 });
  },
  deleteSite(siteId: string) {
    return apiRequest<{ ok: true }>(`/api/sites/${enc(siteId)}`, { method: 'DELETE', timeoutMs: 45_000 });
  },

  // Certificates
  listCertificates() {
    return apiRequest<{ certificates: Certificate[] }>('/api/certificates');
  },
  getCertificate(certificateId: string) {
    return apiRequest<{ certificate: CertificateDetail }>(`/api/certificates/${enc(certificateId)}`);
  },
  createCertificate(input: CreateCertificateRequest) {
    return apiRequest<{ certificate: CertificateDetail }>('/api/certificates', {
      method: 'POST',
      body: input,
      timeoutMs: 240_000,
    });
  },
  uploadCertificate(input: UploadCertificateRequest) {
    return apiRequest<{ certificate: CertificateDetail }>('/api/certificates/upload', { method: 'POST', body: input });
  },
  verifyCertificate(certificateId: string) {
    return apiRequest<{ certificate: CertificateDetail }>(`/api/certificates/${enc(certificateId)}/verify`, {
      method: 'POST',
      body: {},
      timeoutMs: 240_000,
    });
  },
  renewCertificate(certificateId: string) {
    return apiRequest<{ certificate: CertificateDetail }>(`/api/certificates/${enc(certificateId)}/renew`, {
      method: 'POST',
      body: {},
      timeoutMs: 240_000,
    });
  },
  deployCertificate(certificateId: string, nodeId: string) {
    return apiRequest<{ deployment: CertificateDeployment }>(`/api/certificates/${enc(certificateId)}/deploy`, {
      method: 'POST',
      body: { nodeId },
      timeoutMs: 60_000,
    });
  },
  deleteCertificate(certificateId: string) {
    return apiRequest<{ ok: true }>(`/api/certificates/${enc(certificateId)}`, { method: 'DELETE' });
  },

  // Databases
  listDatabaseInstances(nodeId: string) {
    return apiRequest<{ instances: DatabaseInstanceView[] }>(`${nodeBase(nodeId)}/databases`);
  },
  createDockerDatabase(nodeId: string, input: CreateDockerDatabaseRequest) {
    return apiRequest<{ instance: DatabaseInstanceView }>(`${nodeBase(nodeId)}/databases/docker`, {
      method: 'POST',
      body: input,
      timeoutMs: 16 * 60_000,
    });
  },
  createExternalDatabase(nodeId: string, input: CreateExternalDatabaseRequest) {
    return apiRequest<{ instance: DatabaseInstanceView }>(`${nodeBase(nodeId)}/databases/external`, {
      method: 'POST',
      body: input,
    });
  },
  deleteDatabaseInstance(instanceId: string, removeVolume: boolean) {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}?removeVolume=${removeVolume}`, {
      method: 'DELETE',
      timeoutMs: 90_000,
    });
  },
  testDatabaseInstance(instanceId: string) {
    return apiRequest<DatabaseConnectionTest>(`/api/databases/${enc(instanceId)}/test`, {
      method: 'POST',
      body: {},
      timeoutMs: 35_000,
    });
  },
  databaseInstanceAction(instanceId: string, action: 'start' | 'stop' | 'restart') {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}/action`, {
      method: 'POST',
      body: { action },
      timeoutMs: 50_000,
    });
  },
  listInstanceDatabases(instanceId: string) {
    return apiRequest<DatabaseListResult>(`/api/databases/${enc(instanceId)}/databases`, { timeoutMs: 45_000 });
  },
  createInstanceDatabase(instanceId: string, name: string) {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}/databases`, {
      method: 'POST',
      body: { name },
      timeoutMs: 45_000,
    });
  },
  dropInstanceDatabase(instanceId: string, name: string) {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}/databases/drop`, {
      method: 'POST',
      body: { name },
      timeoutMs: 45_000,
    });
  },
  listInstanceUsers(instanceId: string) {
    return apiRequest<DatabaseUserListResult>(`/api/databases/${enc(instanceId)}/users`, { timeoutMs: 45_000 });
  },
  createInstanceUser(instanceId: string, input: CreateDatabaseUserRequest) {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}/users`, {
      method: 'POST',
      body: input,
      timeoutMs: 45_000,
    });
  },
  setInstanceUserPassword(instanceId: string, input: SetDatabaseUserPasswordRequest) {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}/users/password`, {
      method: 'POST',
      body: input,
      timeoutMs: 45_000,
    });
  },
  dropInstanceUser(instanceId: string, input: DropDatabaseUserRequest) {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}/users/drop`, {
      method: 'POST',
      body: input,
      timeoutMs: 90_000,
    });
  },
  listDatabaseBackups(instanceId: string) {
    return apiRequest<DatabaseBackupListResult>(`/api/databases/${enc(instanceId)}/backups`, { timeoutMs: 35_000 });
  },
  createDatabaseBackup(instanceId: string, database: string) {
    return apiRequest<{ backup: DatabaseBackup }>(`/api/databases/${enc(instanceId)}/backups`, {
      method: 'POST',
      body: { database },
      timeoutMs: 21 * 60_000,
    });
  },
  deleteDatabaseBackup(instanceId: string, name: string) {
    return apiRequest<{ ok: true }>(`/api/databases/${enc(instanceId)}/backups/${enc(name)}`, { method: 'DELETE' });
  },
  createDatabaseBackupTicket(instanceId: string, name: string) {
    return apiRequest<{ ticket: string; url: string }>(
      `/api/databases/${enc(instanceId)}/backups/${enc(name)}/download-ticket`,
      { method: 'POST', body: {} },
    );
  },

  // App store
  getAppCatalog(refresh = false) {
    return apiRequest<AppCatalogResponse>(`/api/apps${refresh ? '?refresh=1' : ''}`, { timeoutMs: 40_000 });
  },
  listInstalledApps(nodeId: string) {
    return apiRequest<InstalledAppsResult>(`${nodeBase(nodeId)}/apps/installed`, { timeoutMs: 40_000 });
  },
  installApp(nodeId: string, input: InstallAppRequest) {
    return apiRequest<{ app: InstalledApp; output: string }>(`${nodeBase(nodeId)}/apps/install`, {
      method: 'POST',
      body: input,
      timeoutMs: 360_000,
    });
  },
  appAction(appId: string, action: 'up' | 'stop' | 'down') {
    return apiRequest<{ ok: true; output: string }>(`/api/node-apps/${enc(appId)}/action`, {
      method: 'POST',
      body: { action },
      timeoutMs: 360_000,
    });
  },
  uninstallApp(appId: string) {
    return apiRequest<{ ok: true }>(`/api/node-apps/${enc(appId)}`, { method: 'DELETE', timeoutMs: 360_000 });
  },

  // Meta / auth / 2FA
  getMeta() {
    return apiRequest<MetaResponse>('/api/meta');
  },
  setupTotp() {
    return apiRequest<TotpSetupResult>('/api/auth/2fa/setup', { method: 'POST', body: {} });
  },
  enableTotp(code: string) {
    return apiRequest<{ user: UserView }>('/api/auth/2fa/enable', { method: 'POST', body: { code } });
  },
  disableTotp(code: string) {
    return apiRequest<{ user: UserView }>('/api/auth/2fa/disable', { method: 'POST', body: { code } });
  },

  // Users
  listUsers() {
    return apiRequest<{ users: UserView[] }>('/api/users');
  },
  createUser(input: CreateUserRequest) {
    return apiRequest<{ user: UserView }>('/api/users', { method: 'POST', body: input });
  },
  updateUser(userId: string, input: UpdateUserRequest) {
    return apiRequest<{ user: UserView }>(`/api/users/${enc(userId)}`, { method: 'PATCH', body: input });
  },
  deleteUser(userId: string) {
    return apiRequest<{ ok: true }>(`/api/users/${enc(userId)}`, { method: 'DELETE' });
  },
  updateNodeAgent(nodeId: string) {
    return apiRequest<UpdateAgentResult>(`${nodeBase(nodeId)}/update`, { method: 'POST', body: {}, timeoutMs: 6 * 60_000 });
  },

  // Audit logs
  listAuditLogs(query: AuditLogQuery = {}) {
    const params = new URLSearchParams();
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    if (query.username) params.set('username', query.username);
    if (query.method) params.set('method', query.method);
    if (query.nodeId) params.set('nodeId', query.nodeId);
    const qs = params.toString();
    return apiRequest<{ logs: AuditLog[]; total: number }>(`/api/audit-logs${qs ? `?${qs}` : ''}`);
  },

  // Alerts
  getAlertStatus() {
    return apiRequest<AlertStatus>('/api/alerts/status');
  },
  listAlertEvents(query: AlertEventQuery = {}) {
    const params = new URLSearchParams();
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    if (query.status) params.set('status', query.status);
    const qs = params.toString();
    return apiRequest<{ events: AlertEvent[]; total: number }>(`/api/alerts/events${qs ? `?${qs}` : ''}`);
  },
  deleteAlertEvent(eventId: string) {
    return apiRequest<{ ok: true }>(`/api/alerts/events/${enc(eventId)}`, { method: 'DELETE' });
  },
  listAlertRules() {
    return apiRequest<{ rules: AlertRule[] }>('/api/alerts/rules');
  },
  createAlertRule(input: AlertRuleInput) {
    return apiRequest<{ rule: AlertRule }>('/api/alerts/rules', { method: 'POST', body: input });
  },
  updateAlertRule(ruleId: string, input: AlertRuleInput) {
    return apiRequest<{ rule: AlertRule }>(`/api/alerts/rules/${enc(ruleId)}`, { method: 'PUT', body: input });
  },
  deleteAlertRule(ruleId: string) {
    return apiRequest<{ ok: true }>(`/api/alerts/rules/${enc(ruleId)}`, { method: 'DELETE' });
  },
  listAlertChannels() {
    return apiRequest<{ channels: AlertChannel[] }>('/api/alerts/channels');
  },
  createAlertChannel(input: AlertChannelInput) {
    return apiRequest<{ channel: AlertChannel }>('/api/alerts/channels', { method: 'POST', body: input });
  },
  updateAlertChannel(channelId: string, input: AlertChannelInput) {
    return apiRequest<{ channel: AlertChannel }>(`/api/alerts/channels/${enc(channelId)}`, { method: 'PUT', body: input });
  },
  deleteAlertChannel(channelId: string) {
    return apiRequest<{ ok: true }>(`/api/alerts/channels/${enc(channelId)}`, { method: 'DELETE' });
  },
  testAlertChannel(channelId: string) {
    return apiRequest<{ ok: true; output: string }>(`/api/alerts/channels/${enc(channelId)}/test`, {
      method: 'POST',
      body: {},
      timeoutMs: 45_000,
    });
  },
  listAlertSilences() {
    return apiRequest<{ silences: AlertSilence[] }>('/api/alerts/silences');
  },
  createAlertSilence(input: AlertSilenceInput) {
    return apiRequest<{ silence: AlertSilence }>('/api/alerts/silences', { method: 'POST', body: input });
  },
  deleteAlertSilence(silenceId: string) {
    return apiRequest<{ ok: true }>(`/api/alerts/silences/${enc(silenceId)}`, { method: 'DELETE' });
  },

  // Firewall / SSH
  getFirewall(nodeId: string) {
    return apiRequest<FirewallStatus>(`${nodeBase(nodeId)}/firewall`);
  },
  addFirewallRule(nodeId: string, input: FirewallRuleInput) {
    return apiRequest<FirewallStatus>(`${nodeBase(nodeId)}/firewall/rules`, { method: 'POST', body: input });
  },
  deleteFirewallRule(nodeId: string, number: number) {
    return apiRequest<FirewallStatus>(`${nodeBase(nodeId)}/firewall/rules/${number}`, { method: 'DELETE' });
  },
  toggleFirewall(nodeId: string, enabled: boolean) {
    return apiRequest<FirewallStatus>(`${nodeBase(nodeId)}/firewall/toggle`, { method: 'POST', body: { enabled } });
  },
  reloadFirewall(nodeId: string) {
    return apiRequest<FirewallStatus>(`${nodeBase(nodeId)}/firewall/reload`, { method: 'POST', body: {} });
  },
  getSsh(nodeId: string) {
    return apiRequest<SshStatus>(`${nodeBase(nodeId)}/ssh`);
  },
  applySsh(nodeId: string, input: SshHardening) {
    return apiRequest<SshApplyResult>(`${nodeBase(nodeId)}/ssh`, { method: 'POST', body: input, timeoutMs: 60_000 });
  },

  // Services (OpenRC)
  listServices(nodeId: string) {
    return apiRequest<ServicesOverview>(`${nodeBase(nodeId)}/services`, { timeoutMs: 100_000 });
  },
  serviceAction(nodeId: string, input: ServiceActionRequest) {
    return apiRequest<ServiceActionResult>(`${nodeBase(nodeId)}/services/action`, {
      method: 'POST',
      body: input,
      timeoutMs: 170_000,
    });
  },
  setServiceRunlevels(nodeId: string, input: ServiceRunlevelsRequest) {
    return apiRequest<ServiceRunlevelsResult>(`${nodeBase(nodeId)}/services/runlevels`, {
      method: 'PUT',
      body: input,
      timeoutMs: 170_000,
    });
  },
  createCustomService(nodeId: string, definition: CustomServiceDefinition) {
    return apiRequest<CustomServiceResult>(`${nodeBase(nodeId)}/services/custom`, {
      method: 'POST',
      body: { definition },
      timeoutMs: 170_000,
    });
  },
  getCustomService(nodeId: string, name: string) {
    return apiRequest<CustomServiceResult>(`${nodeBase(nodeId)}/services/custom/${enc(name)}`, { timeoutMs: 100_000 });
  },
  updateCustomService(nodeId: string, name: string, definition: CustomServiceDefinition) {
    return apiRequest<CustomServiceResult>(`${nodeBase(nodeId)}/services/custom/${enc(name)}`, {
      method: 'PUT',
      body: { definition },
      timeoutMs: 170_000,
    });
  },
  deleteCustomService(nodeId: string, name: string) {
    return apiRequest<{ ok: true }>(`${nodeBase(nodeId)}/services/custom/${enc(name)}`, {
      method: 'DELETE',
      timeoutMs: 170_000,
    });
  },
  getCustomServiceLogs(nodeId: string, name: string, lines = 200) {
    return apiRequest<CustomServiceLogs>(`${nodeBase(nodeId)}/services/custom/${enc(name)}/logs?lines=${lines}`, {
      timeoutMs: 100_000,
    });
  },

  // Batch
  batchExecute(input: BatchExecuteRequest) {
    return apiRequest<BatchExecuteResult>('/api/batch/execute', {
      method: 'POST',
      body: input,
      timeoutMs: (input.timeoutSeconds + 45) * 1000,
    });
  },
  batchDistribute(input: BatchDistributeRequest) {
    return apiRequest<BatchExecuteResult>('/api/batch/distribute', {
      method: 'POST',
      body: input,
      timeoutMs: 5 * 60_000,
    });
  },

  // Backups
  listBackupRepositories() {
    return apiRequest<{ repositories: BackupRepository[] }>('/api/backup-repositories');
  },
  createBackupRepository(input: BackupRepositoryInput) {
    return apiRequest<{ repository: BackupRepository }>('/api/backup-repositories', { method: 'POST', body: input });
  },
  updateBackupRepository(repoId: string, input: BackupRepositoryInput) {
    return apiRequest<{ repository: BackupRepository }>(`/api/backup-repositories/${enc(repoId)}`, {
      method: 'PUT',
      body: input,
    });
  },
  deleteBackupRepository(repoId: string) {
    return apiRequest<{ ok: true }>(`/api/backup-repositories/${enc(repoId)}`, { method: 'DELETE' });
  },
  testBackupRepository(repoId: string) {
    return apiRequest<BackupRepositoryTest>(`/api/backup-repositories/${enc(repoId)}/test`, {
      method: 'POST',
      body: {},
      timeoutMs: 45_000,
    });
  },
  listBackupRecords(repoId: string) {
    return apiRequest<{ records: BackupRecord[] }>(`/api/backup-repositories/${enc(repoId)}/records`);
  },
  createBackup(input: CreateBackupRequest) {
    return apiRequest<{ record: BackupRecord }>('/api/backups', {
      method: 'POST',
      body: input,
      timeoutMs: null,
    });
  },
  deleteBackup(backupId: string) {
    return apiRequest<{ ok: true }>(`/api/backups/${enc(backupId)}`, { method: 'DELETE', timeoutMs: 60_000 });
  },
  async downloadBackup(record: BackupRecord) {
    const headers: Record<string, string> = {};
    const token = getStoredToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    let response: Response;
    try {
      response = await fetch(`/api/backups/${enc(record.id)}/download`, {
        headers,
        signal: AbortSignal.timeout(10 * 60_000),
      });
    } catch {
      throw new ApiError(0, 'network_error', '无法连接主控服务');
    }
    if (!response.ok) {
      if (response.status === 401) notifyUnauthorized();
      let message = `下载失败 (${response.status})`;
      try {
        const payload = (await response.json()) as { error?: { message?: string } };
        if (payload.error?.message) message = payload.error.message;
      } catch {
        // keep fallback message
      }
      throw new ApiError(response.status, 'download_failed', message);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = record.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};

export type { DockerContainer, DockerNetworkListResult, ScheduledTask, TaskExecution };
