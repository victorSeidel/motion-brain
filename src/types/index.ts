export type SessionStatus =
  | "waiting_for_host"
  | "waiting_for_controller"
  | "connected"
  | "active"
  | "paused"
  | "disconnected"
  | "expired"
  | "closed";
export interface Session {
  id: string;
  code: string;
  host_hash: string;
  game_id: string;
  game_name: string;
  protocol: string;
  status: SessionStatus;
  created_at: number;
  expires_at: number;
  last_activity: number;
  max_controllers: number;
  metadata: string;
  host_connected: number;
}
export interface Controller {
  id: string;
  session_id: string;
  token_hash: string;
  device_name: string;
  profile: string;
  created_at: number;
  last_seen: number;
  connected: number;
  revoked: number;
}
