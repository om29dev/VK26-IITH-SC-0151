import os
from pathlib import Path
from typing import Optional
from dotenv import dotenv_values, load_dotenv

# Locate and load environment variables from backend/.env
BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
load_dotenv(BACKEND_DIR / ".env")
# The project root .env, which docker compose also reads, fills what is still unset or empty
for _key, _value in dotenv_values(BACKEND_DIR.parent / ".env").items():
    if _value and not os.environ.get(_key):
        os.environ[_key] = _value


def _get_bool(key: str, default: bool) -> bool:
    val = os.getenv(key)
    if val is None:
        return default
    return val.strip().lower() in ("true", "1", "yes", "on")


# Telemetry topic of every node. Not "niriksha/#": the backend publishes alerts
# under niriksha/poles/<n>/alerts and must not read them back as telemetry.
DEFAULT_MQTT_TOPIC = "niriksha/poles/+/telemetry"


class Settings:
    # PostgreSQL Configuration
    DB_HOST: str = os.getenv("DB_HOST", "localhost")
    DB_PORT: int = int(os.getenv("DB_PORT", "5432"))
    DB_USER: str = os.getenv("DB_USER", "postgres")
    DB_PASSWORD: str = os.getenv("DB_PASSWORD", "postgres")
    DB_NAME: str = os.getenv("DB_NAME", "iot_dashboard")
    DB_MIN_POOL: int = int(os.getenv("DB_MIN_POOL_SIZE", "2"))
    DB_MAX_POOL: int = int(os.getenv("DB_MAX_POOL_SIZE", "10"))

    # Redis Cache, Rate Limiting & WebSocket Pub/Sub
    REDIS_ENABLED: bool = _get_bool("REDIS_ENABLED", True)
    REDIS_URL: str = os.getenv("REDIS_URL", "redis://localhost:6379/0").strip()
    RATE_LIMIT_ENABLED: bool = _get_bool("RATE_LIMIT_ENABLED", True)
    RATE_LIMIT_REQUESTS: int = int(os.getenv("RATE_LIMIT_REQUESTS", "300"))
    RATE_LIMIT_WINDOW_SEC: int = int(os.getenv("RATE_LIMIT_WINDOW_SEC", "60"))

    # Reverse geocoding of node positions; empty turns it off
    GEOCODER_URL: str = os.getenv("GEOCODER_URL", "https://nominatim.openstreetmap.org/reverse")
    BIGDATACLOUD_API_KEY: str = os.getenv("BIGDATACLOUD_API_KEY", "").strip()

    # Batch Flushing
    BATCH_INTERVAL_SEC: float = float(os.getenv("BATCH_FLUSH_INTERVAL_MS", "300")) / 1000.0
    BATCH_MAX_SIZE: int = int(os.getenv("BATCH_BUFFER_MAX_SIZE", "50"))
    # Packets held in memory while PostgreSQL is unreachable; the oldest are dropped past this
    BATCH_BUFFER_CAP: int = int(os.getenv("BATCH_BUFFER_CAP", "20000"))
    # Seconds between attempts to reach PostgreSQL when it was down at start-up
    DB_RETRY_MAX_SEC: float = float(os.getenv("DB_RETRY_MAX_SEC", "30"))
    # Days of telemetry and forecasts kept; 0 keeps everything
    TELEMETRY_RETENTION_DAYS: float = float(os.getenv("TELEMETRY_RETENTION_DAYS", "30"))
    FORECAST_RETENTION_DAYS: float = float(os.getenv("FORECAST_RETENTION_DAYS", "30"))
    # One stored forecast per node per this many seconds
    FORECAST_PERSIST_INTERVAL_SEC: float = float(os.getenv("FORECAST_PERSIST_INTERVAL_SEC", "60"))

    # HTTP Server
    SERVER_HOST: str = os.getenv("SERVER_HOST", "127.0.0.1")
    SERVER_PORT: int = int(os.getenv("SERVER_PORT", "8000"))

    # Physical Serial COM
    SERIAL_PORT: Optional[str] = os.getenv("SERIAL_PORT", "").strip() or None
    SERIAL_BAUD: int = int(os.getenv("SERIAL_BAUD", "115200"))

    # Industrial MQTT Broker
    MQTT_ENABLED: bool = _get_bool("MQTT_ENABLED", True)
    MQTT_HOST: str = os.getenv("MQTT_BROKER_HOST", "localhost")
    MQTT_PORT: int = int(os.getenv("MQTT_BROKER_PORT", "1883"))
    MQTT_TOPIC: str = os.getenv("MQTT_TOPIC", DEFAULT_MQTT_TOPIC)
    MQTT_USERNAME: Optional[str] = os.getenv("MQTT_USERNAME", "").strip() or None
    MQTT_PASSWORD: Optional[str] = os.getenv("MQTT_PASSWORD", "").strip() or None
    MQTT_CLIENT_ID: str = os.getenv("MQTT_CLIENT_ID", "niriksha_backend_ingestor")
    # Client certificate for brokers that require one (AWS IoT Core, port 8883)
    MQTT_CLIENT_CERT: str = os.getenv("MQTT_CLIENT_CERT", "").strip()
    MQTT_CLIENT_KEY: str = os.getenv("MQTT_CLIENT_KEY", "").strip()

    # Assistant chat log; the model itself is set by AI_PROVIDER / BEDROCK_* / OLLAMA_*
    AI_PROVIDER: str = os.getenv("AI_PROVIDER", "bedrock").strip().lower() or "bedrock"
    OLLAMA_HOST: str = os.getenv("OLLAMA_HOST", "").strip().rstrip("/")
    OLLAMA_MODEL: str = os.getenv("OLLAMA_MODEL", "").strip()
    SAVE_AI_MARKDOWN: bool = _get_bool("SAVE_AI_MARKDOWN", True)
    AI_MARKDOWN_DIR: Path = BACKEND_DIR / os.getenv("AI_MARKDOWN_DIR", "data/ai_logs")

    # Access control: cognito accounts (default), alb behind the internal load balancer, off for development.
    # "local" was the earlier name of the sign-in screen and still selects it.
    AUTH_MODE: str = os.getenv("AUTH_MODE", "cognito").strip().lower().replace("local", "cognito")
    # Signs session cookies; empty creates data/auth_secret on first use
    AUTH_SECRET: str = os.getenv("AUTH_SECRET", "").strip()
    CORS_ORIGINS: list = [
        o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()
    ]
    # Dev servers on other loopback ports (tests, previews); turn off when deployed
    CORS_ORIGIN_REGEX: Optional[str] = (
        r"^http://(localhost|127\.0\.0\.1)(:\d+)?$" if _get_bool("CORS_ALLOW_LOCALHOST", True) else None
    )


settings = Settings()
