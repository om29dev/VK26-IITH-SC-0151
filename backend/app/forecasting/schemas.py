from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field

ForecastStatus = Literal[
    "MODEL_READY",
    "WARMING_UP",
    "SENSOR_UNAVAILABLE",
    "INSUFFICIENT_HISTORY",
    "OUT_OF_DOMAIN",
    "MODEL_UNAVAILABLE",
]

FORECAST_HORIZONS_MINUTES: tuple[int, ...] = (5, 10, 15)


class ForecastHorizonsResponse(BaseModel):
    five_minutes: Optional[float] = Field(None, alias="5_minutes")
    ten_minutes: Optional[float] = Field(None, alias="10_minutes")
    fifteen_minutes: Optional[float] = Field(None, alias="15_minutes")

    model_config = {"populate_by_name": True}


class PoleForecastResponse(BaseModel):
    pole_id: int
    model_name: str = "NIRIKSHA FloodCast"
    model_version: str = "floodcast-xgb-v2"
    generated_at: Optional[str] = None
    current_depth_cm: Optional[float] = None
    forecast: ForecastHorizonsResponse = Field(default_factory=ForecastHorizonsResponse)
    rise_rate_cm_per_minute: Optional[float] = None
    forecast_status: ForecastStatus
    status_detail: str = ""
    data_quality: str = "UNKNOWN"
    observed_buckets: int = 0
    required_buckets: int = 7
    out_of_domain_reasons: List[str] = Field(default_factory=list)
    unit: str = "cm"
    site_warning_threshold_cm: Optional[float] = None
    threshold_breach_horizon_minutes: Optional[int] = None
    escalation_warning: bool = False


class ForecastHistoryEntry(BaseModel):
    pole_id: int
    generated_at: str
    bucket_timestamp: float
    current_depth_cm: float
    pred_5m_cm: Optional[float] = None
    pred_10m_cm: Optional[float] = None
    pred_15m_cm: Optional[float] = None
    rise_rate_cm_per_minute: Optional[float] = None
    forecast_status: ForecastStatus


class ForecastSystemStatusResponse(BaseModel):
    model_name: str = "NIRIKSHA FloodCast"
    model_loaded: bool
    model_version: str
    model_path: str
    feature_names: List[str] = Field(default_factory=list)
    horizons_minutes: List[int] = Field(default_factory=lambda: [5, 10, 15])
    training_dataset_doi: Optional[str] = None
    training_dataset_license: Optional[str] = None
    trained_at: Optional[str] = None
    valid_domain_bounds: Dict[str, float] = Field(default_factory=dict)
    pole_statuses: Dict[int, ForecastStatus] = Field(default_factory=dict)
    limitations: List[str] = Field(default_factory=list)
    experimental: bool = True
    experimental_note: str = (
        "Experimental: on the FloodNet test period most early warnings were false alarms. "
        "Do not rely on it as the only flood warning."
    )
    error: Optional[str] = None


class WebSocketFloodForecastPayload(BaseModel):
    status: ForecastStatus
    model_version: str = "floodcast-xgb-v2"
    generated_at: Optional[str] = None
    current_depth_cm: Optional[float] = None
    rise_rate_cm_per_minute: Optional[float] = None
    observed_buckets: int = 0
    required_buckets: int = 7
    status_detail: str = ""
    out_of_domain_reasons: List[str] = Field(default_factory=list)
    horizons: Dict[str, Optional[float]] = Field(default_factory=lambda: {"5": None, "10": None, "15": None})
