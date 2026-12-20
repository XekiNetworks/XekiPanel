export const AGENT_NAMESPACE = '/agent';
export const CLIENT_NAMESPACE = '/client';

export const AGENT_EVENTS = {
  REGISTER: 'agent:register',
  HEARTBEAT: 'heartbeat',
  HEARTBEAT_ACK: 'heartbeat:ack',
  TELEMETRY_PUSH: 'telemetry:push',
  RPC_EXEC: 'rpc:exec',
  TASK_PROGRESS: 'task:progress',
  STREAM_PTY_OPEN: 'stream:pty:open',
  STREAM_PTY_INPUT: 'stream:pty:input',
  STREAM_PTY_RESIZE: 'stream:pty:resize',
  STREAM_PTY_CLOSE: 'stream:pty:close',
  STREAM_PTY_DATA: 'stream:pty:data',
  STREAM_PTY_EXIT: 'stream:pty:exit',
  STREAM_PTY_ERROR: 'stream:pty:error',
  STREAM_LOGS_OPEN: 'stream:logs:open',
  STREAM_LOGS_CLOSE: 'stream:logs:close',
  STREAM_LOGS_DATA: 'stream:logs:data',
  STREAM_LOGS_END: 'stream:logs:end',
  STREAM_LOGS_ERROR: 'stream:logs:error',
} as const;

export const CLIENT_EVENTS = {
  NODES_SNAPSHOT: 'nodes:snapshot',
  NODE_STATUS: 'node:status',
  NODE_UPDATED: 'node:updated',
  NODE_REMOVED: 'node:removed',
  TELEMETRY_UPDATE: 'telemetry:update',
  TASK_PROGRESS: 'task:progress',
  STREAM_PTY_OPEN: 'stream:pty:open',
  STREAM_PTY_INPUT: 'stream:pty:input',
  STREAM_PTY_RESIZE: 'stream:pty:resize',
  STREAM_PTY_CLOSE: 'stream:pty:close',
  STREAM_PTY_DATA: 'stream:pty:data',
  STREAM_PTY_EXIT: 'stream:pty:exit',
  STREAM_PTY_ERROR: 'stream:pty:error',
  STREAM_LOGS_START: 'stream:logs:start',
  STREAM_LOGS_CLOSE: 'stream:logs:close',
  STREAM_LOGS_DATA: 'stream:logs:data',
  STREAM_LOGS_END: 'stream:logs:end',
  STREAM_LOGS_ERROR: 'stream:logs:error',
} as const;

export const TELEMETRY_INTERVAL_RANGE = { minSeconds: 1, maxSeconds: 2 } as const;
export const RPC_DEFAULT_TIMEOUT_MS = 15_000;
export const PTY_MAX_INPUT_BYTES = 64 * 1024;
