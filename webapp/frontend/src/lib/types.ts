export type Role = "viewer" | "operator" | "admin";
export type Sev = "info" | "warning" | "critical";

export interface User {
  id: number;
  username: string;
  display: string;
  role: Role;
  disabled: boolean;
  created_at?: number;
  last_login_at?: number | null;
  prefs: Record<string, unknown>;
}

export interface ServerInfo {
  version: string;
  protocol: number;
  ws_url: string;
  update_refs: string[];
  repo: string;
  push_key: string | null;
  offline_s: number;
  time: number;
}

export interface ArgSpec {
  t: "int" | "num" | "enum" | "bool" | "str";
  min?: number;
  max?: number;
  step?: number;
  values?: (string | number)[];
  max_len?: number;
  opt?: boolean;
  default?: unknown;
}

export interface CommandSpec {
  id: string;
  label: string;
  role: Role;
  danger?: boolean;
  confirm?: string;
  confirm_when?: Record<string, unknown>;
  group?: string;
  hint?: string;
  args: Record<string, ArgSpec>;
}

export interface MetricMeta {
  label?: string;
  unit?: string;
  scale?: number;
  digits?: number;
  min?: number;
  max?: number;
  kind?: string;
  group?: string;
  tag?: string;
}

export interface AlarmDef {
  id: string;
  path: string;
  op: string;
  value?: unknown;
  each?: string;
  key?: string;
  hyst?: number;
  delay?: number;
  sev: Sev;
  text: string;
}

export interface Widget {
  w: string;
  label?: string;
  path?: string;
  [k: string]: unknown;
}

export interface Schema {
  title?: string | null;
  view?: string | null;
  icon?: string | null;
  fuel_tags?: string[];
  metrics: Record<string, MetricMeta>;
  commands: CommandSpec[];
  alarms: AlarmDef[];
  widgets: Widget[];
}

export interface Firmware {
  lib?: string;
  role?: string;
  ref?: string;
  sha?: string;
  installed?: number;
  last_update?: { ok: boolean; ref: string; t: number; err?: string } | null;
}

export type DeviceState = Record<string, any>;

export interface Device {
  id: string;
  name: string;
  role: string;
  status: "pending" | "adopted" | "rejected";
  token_hint: string | null;
  iid: string | null;
  replaces: string | null;
  cid: number | null;
  label: string | null;
  proto: number | null;
  fw: Firmware;
  caps: string[];
  schema: Schema | null;
  color: string | null;
  icon: string | null;
  notes: string;
  sort: number;
  legacy: boolean;
  offline_alarm: boolean;
  created_at: number;
  adopted_at: number | null;
  last_seen: number | null;
  last_ip: string | null;
  online: boolean;
  connected: boolean;
  connected_at: number | null;
  remote: boolean | null;
  identify: boolean;
  update: { ref: string; latest: string; behind: number | null } | null;
  state_at: number | null;
  state?: DeviceState | null;
}

export interface Alarm {
  key: string;
  device_id: string | null;
  device_name: string;
  rule: string;
  sev: Sev;
  text: string;
  active: boolean;
  raised_at: number;
  acked: boolean;
  acked_by: string | null;
  acked_at: number | null;
  cleared_at: number | null;
  shelved_until: number | null;
  shelved_by: string | null;
  shelved: boolean;
  count: number;
}

export interface AlarmCounts {
  critical: number;
  warning: number;
  info: number;
  unacked: number;
  shelved: number;
}

export interface Adoption {
  mode: "open" | "closed" | "timed";
  until: number | null;
  open: boolean;
  join_key: string;
}

export interface DeviceEvent {
  device_id?: string;
  ts: number;
  text: string;
}

export interface AuditEntry {
  id: number;
  ts: number;
  kind: string;
  action: string;
  user_id: number | null;
  username: string | null;
  ip: string | null;
  device_id: string | null;
  device_name: string | null;
  detail: string | null;
  ok: number | null;
  result: string | null;
}

export interface SeriesInfo extends MetricMeta {
  id: number;
  device_id: string;
  device_name: string;
  key: string;
  removed: boolean;
}

export interface HistoryResult {
  tier: "raw" | "1m" | "1h";
  step: number;
  t: number[];
  series: Record<string, { v: (number | null)[]; min?: (number | null)[]; max?: (number | null)[] }>;
}
