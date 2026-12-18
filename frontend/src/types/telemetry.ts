export interface SensorPoint {
  val: number | null;
  status: string;
  unit?: string;
  is_upright?: boolean | null;
}

export interface TelemetryPacket {
  seq: number;
  timestamp: number;
  pole_id: number;
  mesh_node_id?: number | string | null;
  created_at?: string | null;
  /** The backend document this was read from, for the packet inspector */
  wire?: unknown;
  is_online?: boolean;
  alert_message?: string | null;
  temperature?: number | null;
  humidity?: number | null;
  water_depth?: number | null;
  distance?: number | null;
  rise_rate?: number | null;
  us_quality?: number | null;
  is_upright?: boolean | null;
  voltage?: number | null;
  current_a?: number | null;
  power?: number | null;
  energy?: number | null;
  frequency?: number | null;
  pf?: number | null;
  mq2?: number | null;
  mq7?: number | null;
  mq135?: number | null;
  mq136?: number | null;
  accel_x?: number | null;
  accel_y?: number | null;
  accel_z?: number | null;
  gyro_x?: number | null;
  gyro_y?: number | null;
  gyro_z?: number | null;
  pitch?: number | null;
  roll?: number | null;
  tilt_angle?: number | null;
  mpu_temperature?: number | null;
  spikes_rejected?: number | null;
  battery_v?: number | null;
  battery_pct?: number | null;
  uptime_s?: number | null;
  mesh_nodes?: number | null;
  all_online?: boolean | null;
  alert?: boolean | null;
  alert_code?: number | null;
  alert_text?: string | null;
  muted?: boolean | null;
  is_gateway_heartbeat?: boolean;
  electrocution_risk_index?: number;
  fire_combustion_index?: number | null;
  anomaly_score?: number | null;
  is_ml_anomaly?: boolean | null;
  flood_forecast?: WebSocketFloodForecast;
  sensors?: Record<string, SensorPoint>;
  status: string;
  source?: string;
}

export type ForecastStatus =
  | 'MODEL_READY'
  | 'WARMING_UP'
  | 'SENSOR_UNAVAILABLE'
  | 'INSUFFICIENT_HISTORY'
  | 'OUT_OF_DOMAIN'
  | 'MODEL_UNAVAILABLE';

export interface WebSocketFloodForecast {
  status: ForecastStatus;
  model_version?: string;
  generated_at?: string | null;
  current_depth_cm?: number | null;
  rise_rate_cm_per_minute?: number | null;
  observed_buckets?: number;
  required_buckets?: number;
  status_detail?: string;
  out_of_domain_reasons?: string[];
  horizons: {
    '5': number | null;
    '10': number | null;
    '15': number | null;
  };
}

export interface PoleForecastApiResponse {
  pole_id: number;
  model_name: string;
  model_version: string;
  generated_at: string | null;
  current_depth_cm: number | null;
  forecast: {
    '5_minutes': number | null;
    '10_minutes': number | null;
    '15_minutes': number | null;
  };
  rise_rate_cm_per_minute: number | null;
  forecast_status: ForecastStatus;
  status_detail: string;
  data_quality: string;
  observed_buckets: number;
  required_buckets: number;
  out_of_domain_reasons: string[];
  unit: string;
  site_warning_threshold_cm: number | null;
  threshold_breach_horizon_minutes: number | null;
  escalation_warning: boolean;
}

export interface PortInfo {
  device: string;
  description: string;
  hwid: string;
}

/** A node's permanent key (uid). The number shown to people can differ. */
export type PoleId = number;

export interface PoleState {
  isDown: boolean;
  isOffline: boolean;
  secondsSince: number | null;
}

export type TimeRangeOption = 'realtime' | '1h' | '6h' | '24h';

export type AlertWorkflowStatus = 'UNRESOLVED' | 'ASSIGNED' | 'IN_PROGRESS' | 'RESOLVED';

export interface PersistentAlert {
  id: number;
  pole_id: PoleId;
  alert_type: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  description: string;
  trigger_value: number | null;
  unit: string;
  status: AlertWorkflowStatus;
  assigned_to?: string | null;
  assigned_at?: string | null;
  notes?: string | null;
  triggered_at: string;
  updated_at?: string | null;
  resolved_at?: string | null;
  resolved_by?: string | null;
}
