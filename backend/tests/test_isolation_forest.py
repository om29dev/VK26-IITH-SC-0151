from app.analytics.isolation_forest import PoleIsolationForestBank


class TestPoleIsolationForestBank:
    def test_warmup_and_outlier_scoring(self):
        bank = PoleIsolationForestBank(window_size=60, min_samples=15, fit_every=5, contamination=0.1)

        for _ in range(15):
            diag = bank.score_packet(
                1,
                {
                    "voltage": 0.5,
                    "water_depth": 12.0,
                    "current_a": 0.0,
                    "tilt_angle": 0.5,
                    "is_upright": True,
                },
            )
        assert diag["fitted"] is True
        assert 0.0 <= diag["anomaly_score"] <= 1.0

        # Extreme electrical + water submersion + tilt spike should trigger anomaly
        spike = bank.score_packet(
            1,
            {
                "voltage": 45.0,
                "water_depth": 145.0,
                "current_a": 15.0,
                "tilt_angle": 35.0,
                "is_upright": False,
            },
        )
        assert spike["is_anomaly"] is True
        assert spike["anomaly_score"] > diag["anomaly_score"]
