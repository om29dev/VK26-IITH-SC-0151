from app.analytics.fusion_engine import MultiSensorFusionEngine


class TestMultiSensorFusionEngine:
    def test_electrocution_risk_edge_cases(self):
        fusion = MultiSensorFusionEngine()

        assert fusion.compute_electrocution_risk(voltage=None, water_depth=150.0) == 0.0
        assert fusion.compute_electrocution_risk(voltage=0.0, water_depth=50.0) == 0.0
        assert fusion.compute_electrocution_risk(voltage=-1.5, water_depth=50.0) == 0.0

        risk_dry = fusion.compute_electrocution_risk(voltage=3.0, water_depth=None)
        assert risk_dry == 42.0

        risk_submerged = fusion.compute_electrocution_risk(voltage=3.0, water_depth=100.0)
        assert risk_submerged > risk_dry
        assert risk_submerged == 63.0

        assert fusion.compute_electrocution_risk(voltage=12.0, water_depth=200.0) == 100.0

    def test_tilt_debounce_filter_edge_cases(self):
        fusion = MultiSensorFusionEngine()
        pole_id = 1

        packet_tilt_1 = {
            "pole_id": pole_id,
            "voltage": 2.5,
            "water_depth": 10.0,
            "is_upright": False,
        }
        alerts_1 = fusion.evaluate_hazards(packet_tilt_1)
        assert len([a for a in alerts_1 if a["alert_type"] == "tilt_collapse"]) == 0

        packet_tilt_2 = {
            "pole_id": pole_id,
            "voltage": 2.5,
            "water_depth": 10.0,
            "is_upright": False,
        }
        alerts_2 = fusion.evaluate_hazards(packet_tilt_2)
        tilt_alerts = [a for a in alerts_2 if a["alert_type"] == "tilt_collapse"]
        assert len(tilt_alerts) == 1
        assert tilt_alerts[0]["severity"] == "critical"

        packet_upright = {
            "pole_id": pole_id,
            "voltage": 2.5,
            "water_depth": 10.0,
            "is_upright": True,
        }
        alerts_3 = fusion.evaluate_hazards(packet_upright)
        assert len([a for a in alerts_3 if a["alert_type"] == "tilt_collapse"]) == 0

        alerts_4 = fusion.evaluate_hazards(packet_tilt_1)
        assert len([a for a in alerts_4 if a["alert_type"] == "tilt_collapse"]) == 0

    def test_multi_pole_tilt_counter_isolation(self):
        fusion = MultiSensorFusionEngine()
        fusion.evaluate_hazards({"pole_id": 1, "is_upright": False})
        alerts_p2 = fusion.evaluate_hazards({"pole_id": 2, "is_upright": False})
        assert not any(a["alert_type"] == "tilt_collapse" for a in alerts_p2)

        alerts_p1 = fusion.evaluate_hazards({"pole_id": 1, "is_upright": False})
        assert any(a["alert_type"] == "tilt_collapse" for a in alerts_p1)

    def test_tilt_switch_collapse_detection(self):
        fusion = MultiSensorFusionEngine()
        packet = {"pole_id": 3, "is_upright": False}
        assert fusion.evaluate_hazards(packet) == []
        alerts = fusion.evaluate_hazards(packet)
        assert any(a["alert_type"] == "tilt_collapse" for a in alerts)

    def test_voltage_none_packet_evaluation(self):
        fusion = MultiSensorFusionEngine()
        packet = {
            "pole_id": 3,
            "voltage": None,
            "water_depth": 25.0,
            "is_upright": True,
        }
        alerts = fusion.evaluate_hazards(packet)
        assert packet["electrocution_risk_index"] == 0.0
        assert not any(a["alert_type"] == "voltage_surge" for a in alerts)

    def test_one_voltage_rule_for_every_pole(self):
        fusion = MultiSensorFusionEngine()
        for pole_id in (1, 2, 3):
            alerts = fusion.evaluate_hazards({"pole_id": pole_id, "voltage": 230.1, "is_upright": True})
            assert [(a["alert_type"], a["severity"]) for a in alerts] == [("voltage_surge", "critical")]

    def test_voltage_at_the_limit_is_not_an_alarm_on_dry_ground(self):
        fusion = MultiSensorFusionEngine()
        assert fusion.evaluate_hazards({"pole_id": 1, "voltage": 4.9, "is_upright": True}) == []

    def test_rising_water_raises_a_warning_after_two_readings(self):
        fusion = MultiSensorFusionEngine()
        packet = {"pole_id": 2, "voltage": 0.0, "water_depth": 30.0, "is_upright": True}
        assert fusion.evaluate_hazards(packet) == []
        alerts = fusion.evaluate_hazards(packet)
        assert [(a["alert_type"], a["severity"]) for a in alerts] == [("flood_level", "warning")]

    def test_flood_warning_uses_the_calibrated_depth(self):
        fusion = MultiSensorFusionEngine()
        packet = {"pole_id": 1, "water_depth": 30.0, "is_upright": True}
        for _ in range(3):
            assert fusion.evaluate_hazards(packet, flood_warning_cm=50.0) == []

    def test_fire_fusion_and_critical_alert(self):
        fusion = MultiSensorFusionEngine()
        assert fusion.compute_fire_combustion_index(None, None, None) is None
        packet = {"pole_id": 7, "temperature": 55.0, "mq7": 65.0, "mq2": 45.0}
        alerts = fusion.evaluate_hazards(packet)
        assert packet["fire_combustion_index"] >= 75.0
        assert any(alert["alert_type"] == "fire_emergency" and alert["severity"] == "critical" for alert in alerts)
        assert any(alert["alert_type"] == "gas_mq7" and alert["severity"] == "critical" for alert in alerts)

    def test_environmental_warning_thresholds(self):
        fusion = MultiSensorFusionEngine()
        alerts = fusion.evaluate_hazards({
            "pole_id": 8,
            "temperature": 50.0,
            "humidity": 90.0,
            "mq135": 160.0,
            "mq136": 20.0,
        })
        assert {alert["alert_type"] for alert in alerts} == {
            "high_temperature", "high_humidity", "gas_mq135", "gas_mq136",
        }

    def test_tilt_angle_is_debounced_independently_of_the_switch(self):
        fusion = MultiSensorFusionEngine()
        packet = {"pole_id": 9, "is_upright": True, "tilt_angle": 20.0}
        assert fusion.evaluate_hazards(packet) == []
        alerts = fusion.evaluate_hazards(packet)
        tilt_alert = next(alert for alert in alerts if alert["alert_type"] == "landslide_tilt")
        assert tilt_alert["trigger_value"] == 20.0
        assert tilt_alert["unit"] == "°"
