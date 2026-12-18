import logging
import asyncpg

logger = logging.getLogger("db.schema")


async def create_tables_and_indexes(conn: asyncpg.Connection):
    """Executes schema DDL, column migrations, and high-performance indexes."""
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS telemetry (
            id BIGSERIAL PRIMARY KEY,
            seq BIGINT,
            timestamp DOUBLE PRECISION,
            pole_id INT DEFAULT 1,
            mesh_node_id BIGINT,
            temperature DOUBLE PRECISION,
            humidity DOUBLE PRECISION,
            water_depth DOUBLE PRECISION,
            is_upright BOOLEAN,
            voltage DOUBLE PRECISION,
            current_a DOUBLE PRECISION,
            power DOUBLE PRECISION,
            energy DOUBLE PRECISION,
            frequency DOUBLE PRECISION,
            pf DOUBLE PRECISION,
            mq2 DOUBLE PRECISION,
            mq7 DOUBLE PRECISION,
            mq135 DOUBLE PRECISION,
            mq136 DOUBLE PRECISION,
            accel_x DOUBLE PRECISION,
            accel_y DOUBLE PRECISION,
            accel_z DOUBLE PRECISION,
            gyro_x DOUBLE PRECISION,
            gyro_y DOUBLE PRECISION,
            gyro_z DOUBLE PRECISION,
            pitch DOUBLE PRECISION,
            roll DOUBLE PRECISION,
            tilt_angle DOUBLE PRECISION,
            mpu_temperature DOUBLE PRECISION,
            fire_combustion_index DOUBLE PRECISION,
            anomaly_score DOUBLE PRECISION,
            is_ml_anomaly BOOLEAN DEFAULT FALSE,
            sensors_json JSONB,
            status VARCHAR(32) DEFAULT 'NORMAL',
            source VARCHAR(64),
            raw_payload TEXT,
            created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        );
    """)

    # The column always held amperes; the old name said milliamps
    await conn.execute("""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_name='telemetry' AND column_name='current_ma') THEN
                ALTER TABLE telemetry RENAME COLUMN current_ma TO current_a;
            END IF;
        END $$;
    """)

    telemetry_columns = [
        ("pole_id", "INT DEFAULT 1"),
        ("mesh_node_id", "BIGINT"),
        ("temperature", "DOUBLE PRECISION"),
        ("humidity", "DOUBLE PRECISION"),
        ("water_depth", "DOUBLE PRECISION"),
        ("is_upright", "BOOLEAN"),
        ("power", "DOUBLE PRECISION"),
        ("energy", "DOUBLE PRECISION"),
        ("frequency", "DOUBLE PRECISION"),
        ("pf", "DOUBLE PRECISION"),
        ("mq2", "DOUBLE PRECISION"),
        ("mq7", "DOUBLE PRECISION"),
        ("mq135", "DOUBLE PRECISION"),
        ("mq136", "DOUBLE PRECISION"),
        ("sensors_json", "JSONB"),
        ("accel_x", "DOUBLE PRECISION"),
        ("accel_y", "DOUBLE PRECISION"),
        ("accel_z", "DOUBLE PRECISION"),
        ("gyro_x", "DOUBLE PRECISION"),
        ("gyro_y", "DOUBLE PRECISION"),
        ("gyro_z", "DOUBLE PRECISION"),
        ("pitch", "DOUBLE PRECISION"),
        ("roll", "DOUBLE PRECISION"),
        ("tilt_angle", "DOUBLE PRECISION"),
        ("mpu_temperature", "DOUBLE PRECISION"),
        ("fire_combustion_index", "DOUBLE PRECISION"),
        ("anomaly_score", "DOUBLE PRECISION"),
        ("is_ml_anomaly", "BOOLEAN DEFAULT FALSE"),
        ("distance", "DOUBLE PRECISION"),
        ("rise_rate", "DOUBLE PRECISION"),
        ("us_quality", "INT"),
        ("spikes_rejected", "BIGINT"),
        ("battery_v", "DOUBLE PRECISION"),
        ("battery_pct", "INT"),
        ("uptime_s", "BIGINT"),
        ("mesh_nodes", "INT"),
    ]
    for col_name, col_type in telemetry_columns:
        await conn.execute(f"""
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name='telemetry' AND column_name='{col_name}'
                ) THEN
                    ALTER TABLE telemetry ADD COLUMN {col_name} {col_type};
                END IF;
            END $$;
        """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS networks (
            number INT PRIMARY KEY,
            name TEXT NOT NULL,
            serial_port TEXT
        );
    """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS nodes (
            uid INT PRIMARY KEY,
            number INT NOT NULL,
            name TEXT NOT NULL,
            network INT NOT NULL DEFAULT 1,
            role VARCHAR(16) NOT NULL DEFAULT 'relay',
            lat DOUBLE PRECISION,
            lng DOUBLE PRECISION,
            radius DOUBLE PRECISION NOT NULL DEFAULT 170,
            sensors TEXT NOT NULL DEFAULT '[]',
            hardware_id TEXT,
            legacy_pole_id INT,
            deleted BOOLEAN NOT NULL DEFAULT FALSE
        );
    """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS node_addresses (
            lat DOUBLE PRECISION NOT NULL,
            lng DOUBLE PRECISION NOT NULL,
            address TEXT NOT NULL,
            PRIMARY KEY (lat, lng)
        );
    """)
    await conn.execute("ALTER TABLE node_addresses ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'nominatim'")

    # Persistent alerts supporting Alert -> Assign -> Track -> Resolve workflow
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS alerts (
            id BIGSERIAL PRIMARY KEY,
            pole_id INT NOT NULL,
            alert_type VARCHAR(64) NOT NULL,
            severity VARCHAR(32) NOT NULL,
            title TEXT NOT NULL,
            description TEXT,
            trigger_value DOUBLE PRECISION,
            unit VARCHAR(16),
            status VARCHAR(32) DEFAULT 'UNRESOLVED',
            assigned_to VARCHAR(64),
            assigned_at TIMESTAMPTZ,
            notes TEXT,
            triggered_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
            resolved_at TIMESTAMPTZ,
            resolved_by VARCHAR(64)
        );
    """)

    alert_columns = [
        ("assigned_to", "VARCHAR(64)"),
        ("assigned_at", "TIMESTAMPTZ"),
        ("notes", "TEXT"),
        ("updated_at", "TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP"),
        ("source", "VARCHAR(16)"),
    ]
    for col_name, col_type in alert_columns:
        await conn.execute(f"""
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name='alerts' AND column_name='{col_name}'
                ) THEN
                    ALTER TABLE alerts ADD COLUMN {col_name} {col_type};
                END IF;
            END $$;
        """)

    await conn.execute("CREATE INDEX IF NOT EXISTS idx_telemetry_timestamp ON telemetry(timestamp DESC);")
    await conn.execute("CREATE INDEX IF NOT EXISTS idx_telemetry_seq ON telemetry(seq DESC);")
    await conn.execute("CREATE INDEX IF NOT EXISTS idx_telemetry_pole_time ON telemetry(pole_id, timestamp DESC);")
    await conn.execute("CREATE INDEX IF NOT EXISTS idx_alerts_status_time ON alerts(status, triggered_at DESC);")
    await conn.execute("CREATE INDEX IF NOT EXISTS idx_alerts_pole_time ON alerts(pole_id, triggered_at DESC);")

    await _create_access_tables(conn)
    logger.info("Database schema migrations and performance indexes verified.")


async def _create_access_tables(conn: asyncpg.Connection):
    """Users, WebAuthn credentials, the call list, call attempts and the audit trail.
    Phone numbers are stored only as envelope ciphertext plus the last four digits."""
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS app_user (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            cognito_sub TEXT UNIQUE,
            email TEXT,
            display_name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'operator', 'viewer')),
            phone_cipher TEXT,
            phone_last4 TEXT,
            phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
            call_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            disabled BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_app_user_email ON app_user (lower(email)) WHERE email IS NOT NULL;
        ALTER TABLE app_user ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_user ADD COLUMN IF NOT EXISTS session_version INT NOT NULL DEFAULT 0;
        ALTER TABLE app_user ADD COLUMN IF NOT EXISTS birthdate DATE;
        CREATE TABLE IF NOT EXISTS webauthn_credential (
            credential_id BYTEA PRIMARY KEY,
            user_id UUID NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
            public_key BYTEA NOT NULL,
            sign_count BIGINT NOT NULL DEFAULT 0,
            transports TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_used_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS user_session (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id UUID NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
            jti TEXT NOT NULL UNIQUE,
            user_agent TEXT,
            ip_address TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TIMESTAMPTZ NOT NULL,
            revoked_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS idx_user_session_user_active ON user_session (user_id, expires_at) WHERE revoked_at IS NULL;
        CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credential (user_id);
        CREATE TABLE IF NOT EXISTS webauthn_challenge (
            user_id UUID PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
            challenge BYTEA NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE IF NOT EXISTS call_contact (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            label TEXT NOT NULL,
            phone_cipher TEXT NOT NULL,
            phone_last4 TEXT NOT NULL,
            network_ids INT[] NOT NULL DEFAULT '{}',
            verified BOOLEAN NOT NULL DEFAULT FALSE,
            enabled BOOLEAN NOT NULL DEFAULT TRUE,
            added_by UUID REFERENCES app_user(id) ON DELETE SET NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS phone_verification (
            target_kind TEXT NOT NULL CHECK (target_kind IN ('user', 'contact')),
            target_id UUID NOT NULL,
            code_hash TEXT NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            attempts INT NOT NULL DEFAULT 0,
            PRIMARY KEY (target_kind, target_id)
        );
        CREATE TABLE IF NOT EXISTS call_dispatch (
            alert_id BIGINT PRIMARY KEY,
            state TEXT NOT NULL DEFAULT 'CALLING',
            rounds_done INT NOT NULL DEFAULT 0,
            started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS call_attempt (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            alert_id BIGINT NOT NULL,
            target_kind TEXT NOT NULL CHECK (target_kind IN ('user', 'contact')),
            target_id UUID NOT NULL,
            round INT NOT NULL,
            message_id TEXT,
            status TEXT NOT NULL,
            error TEXT,
            at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (alert_id, target_kind, target_id, round)
        );
        CREATE INDEX IF NOT EXISTS idx_call_attempt_alert ON call_attempt (alert_id, round);
        CREATE TABLE IF NOT EXISTS audit_log (
            id BIGSERIAL PRIMARY KEY,
            actor UUID,
            actor_label TEXT NOT NULL,
            action TEXT NOT NULL,
            target TEXT,
            before JSONB,
            after JSONB,
            at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log (at DESC);
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
    """)
