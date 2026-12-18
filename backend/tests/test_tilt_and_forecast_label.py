from app.analytics.tilt_kinematics import compute_tilt_angles
from app.forecasting.flood_predictor import FloodCastService


def test_upright_sideways_and_upside_down_pole():
    assert compute_tilt_angles(0, 0, 9.8)["tilt_angle"] == 0.0
    assert compute_tilt_angles(9.8, 0, 0)["tilt_angle"] == 90.0
    assert compute_tilt_angles(0, 0, -9.8)["tilt_angle"] == 180.0


def test_forecast_status_is_labelled_experimental(tmp_path):
    service = FloodCastService(thresholds_path=tmp_path / "t.json")
    status = service.get_system_status([1]).model_dump()
    assert status["experimental"] is True and status["experimental_note"]
