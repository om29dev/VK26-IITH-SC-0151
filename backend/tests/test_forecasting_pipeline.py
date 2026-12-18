"""
The offline FloodCast tooling, run end to end on small synthetic data: download,
clean, train, evaluate and audit. No network and no real dataset.
"""
import json
import sys

import httpx
import numpy as np
import pandas as pd
import pytest

from app.forecasting import audit, dataset_loader, evaluation, train_model
from app.forecasting.model_loader import load_floodcast_artifacts
from app.forecasting.preprocessing import clean_raw_chunk, preprocess_floodnet_csv, resample_deployment_5min

DEPLOYMENTS = 10
MINUTES = 3 * 24 * 60


def synthetic_export():
    """A reading a minute per deployment, with a flood pulse every few hours."""
    rng = np.random.default_rng(7)
    start = pd.Timestamp("2022-07-01T00:00:00Z")
    frames = []
    for index in range(DEPLOYMENTS):
        minute = np.arange(MINUTES)
        phase = (minute + index * 37) % 360
        # Alternate slow and abrupt floods so every regime occurs
        rise = 4 if index % 2 else 20
        depth_mm = np.where(phase < 120, np.minimum(phase * rise, np.maximum(0, 120 - phase) * rise), 0.0)
        depth_mm = np.where(depth_mm > 0, depth_mm + rng.uniform(0, 3, MINUTES), 0.0)
        frames.append(pd.DataFrame({
            "time": (start + pd.to_timedelta(minute, unit="min")).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "deployment_id": f"dep_{index}", "depth_proc_mm": depth_mm, "error_flag": 0,
        }))
    return pd.concat(frames, ignore_index=True)


@pytest.fixture(scope="module")
def pipeline(tmp_path_factory):
    root = tmp_path_factory.mktemp("floodcast")
    raw_dir, processed, v2, v1 = root / "raw", root / "processed", root / "model", root / "model" / "previous_v1"
    raw_dir.mkdir()
    synthetic_export().to_csv(raw_dir / "FloodNet-data-export.csv", index=False)

    small = dict(train_model.HYPERPARAMETERS, n_estimators=20, max_depth=3)
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(train_model, "HYPERPARAMETERS", small)
        patch.setattr(sys, "argv", ["train", "--raw-csv", str(raw_dir / "FloodNet-data-export.csv"),
                                    "--processed-dir", str(processed), "--model-dir", str(v2)])
        train_model.main()
        patch.setattr(sys, "argv", ["train", "--reuse-processed", "--processed-dir", str(processed),
                                    "--model-dir", str(v1)])
        train_model.main()
    return {"raw": raw_dir, "processed": processed, "v2": v2, "v1": v1}


def test_training_writes_a_model_that_loads_with_its_metadata(pipeline):
    model, metadata, error = load_floodcast_artifacts(
        pipeline["v2"] / "floodcast_xgb.json", pipeline["v2"] / "model_metadata.json")
    assert error is None and model is not None
    assert metadata["splits"]["train_rows"] > 0 and metadata["splits"]["held_out_deployments"]
    assert metadata["valid_domain_bounds"]["max_depth_cm"] > 0


def test_training_refuses_data_it_cannot_use(pipeline, tmp_path, monkeypatch):
    with pytest.raises(ValueError, match="rerun preprocessing"):
        train_model.train_floodcast_regressor(pd.DataFrame({"deployment_id": []}), tmp_path)
    with pytest.raises(ValueError, match="empty"):
        train_model.split_deployments_and_time(pd.DataFrame())
    monkeypatch.setattr(sys, "argv", ["train", "--raw-csv", str(tmp_path / "none.csv"),
                                      "--processed-dir", str(tmp_path)])
    with pytest.raises(SystemExit, match="not found"):
        train_model.main()


def test_the_audit_scores_the_trained_models(pipeline, monkeypatch, capsys):
    monkeypatch.setattr(audit, "DEFAULT_RAW_DIR", pipeline["raw"])
    monkeypatch.setattr(audit, "PROCESSED_CSV", pipeline["processed"] / "floodnet_5min_resampled.csv")
    monkeypatch.setattr(audit, "RAW_CACHE", pipeline["processed"] / "clean.npz")
    monkeypatch.setattr(audit, "DEFAULT_MODEL_DIR", pipeline["v2"])
    monkeypatch.setattr(audit, "V1_DIR", pipeline["v1"])
    monkeypatch.setattr(audit, "REPORT_PATH", pipeline["v2"] / "audit_report.json")
    monkeypatch.setattr(train_model, "HYPERPARAMETERS",
                        dict(train_model.HYPERPARAMETERS, n_estimators=10, max_depth=3))
    audit.main()
    report = json.loads((pipeline["v2"] / "audit_report.json").read_text(encoding="utf-8"))
    scored = report["events"]["chrono_test"]["10cm"]["v2_rolling"]
    assert scored["crossings_scored"] >= scored["warned_in_advance"] >= 0
    assert report["leave_deployments_out"]["deployments"] == DEPLOYMENTS
    assert "Audit written" in capsys.readouterr().out

    monkeypatch.setattr(audit, "DEFAULT_MODEL_DIR", pipeline["raw"])
    with pytest.raises(SystemExit, match="Cannot load"):
        audit.run_audit()


def test_evaluation_command_line(pipeline, monkeypatch, capsys):
    args = ["evaluate", "--model-path", str(pipeline["v2"] / "floodcast_xgb.json"),
            "--metadata-path", str(pipeline["v2"] / "model_metadata.json")]
    monkeypatch.setattr(sys, "argv", args)
    evaluation.main()
    assert json.loads(capsys.readouterr().out)["model_loaded"]
    monkeypatch.setattr(sys, "argv",
                        args + ["--processed-csv", str(pipeline["processed"] / "floodnet_5min_resampled.csv")])
    evaluation.main()
    assert "chrono_test" in json.loads(capsys.readouterr().out)["live_evaluation"]
    monkeypatch.setattr(sys, "argv", ["evaluate", "--model-path", str(pipeline["raw"] / "no.json")])
    with pytest.raises(SystemExit):
        evaluation.main()


def test_a_missing_or_broken_model_is_reported(tmp_path):
    assert load_floodcast_artifacts(tmp_path / "m.json")[2].startswith("FloodCast model artifact not found")
    broken = tmp_path / "broken.json"
    broken.write_text("{", encoding="utf-8")
    assert load_floodcast_artifacts(broken)[0] is None


def test_preprocessing_edges(tmp_path):
    with pytest.raises(ValueError, match="Missing required"):
        clean_raw_chunk(pd.DataFrame({"time": []}))
    assert resample_deployment_5min(pd.DataFrame(columns=["deployment_id", "time", "depth_cm"])).empty
    gapped = pd.DataFrame({
        "deployment_id": ["a", "a"], "depth_cm": [1.0, 3.0],
        "time": pd.to_datetime(["2022-01-01T00:00:00Z", "2022-01-01T00:10:00Z"]),
    })
    assert resample_deployment_5min(gapped, max_short_gap_buckets=1)["depth_cm"].tolist() == [1.0, 2.0, 3.0]
    empty = tmp_path / "empty.csv"
    empty.write_text("time,deployment_id,depth_proc_mm\nbad,a,-1\n", encoding="utf-8")
    with pytest.raises(ValueError, match="No valid"):
        preprocess_floodnet_csv(empty, processed_dir=tmp_path)


FILE = b"time,deployment_id,depth_proc_mm\n2022-01-01,a,1\n"


def serve(monkeypatch, handler):
    real = httpx.Client
    monkeypatch.setattr(dataset_loader.httpx, "Client",
                        lambda **kw: real(transport=httpx.MockTransport(handler), **kw))


def checksum(data=FILE):
    import hashlib

    return "md5:" + hashlib.md5(data).hexdigest()


def test_downloads_are_verified_resumed_and_reused(monkeypatch, tmp_path):
    ranges = []

    def handler(request):
        ranges.append(request.headers.get("range"))
        start = int(ranges[-1].split("=")[1].rstrip("-")) if ranges[-1] else 0
        return httpx.Response(206 if start else 200, content=FILE[start:])

    serve(monkeypatch, handler)
    target = tmp_path / "data.csv"
    (tmp_path / "data.csv.part").write_bytes(FILE[:10])
    result = dataset_loader.stream_download_file("http://x", target, len(FILE), checksum())
    assert result["resumed"] and target.read_bytes() == FILE and ranges == ["bytes=10-"]
    assert dataset_loader.stream_download_file("http://x", target, len(FILE), checksum())["verified"]
    assert len(ranges) == 1, "a verified file is not fetched again"
    target.write_bytes(b"x" * len(FILE))
    dataset_loader.stream_download_file("http://x", target, len(FILE), checksum())
    assert target.read_bytes() == FILE
    with pytest.raises(ValueError, match="Checksum"):
        dataset_loader.stream_download_file("http://x", tmp_path / "other.csv", None, "md5:00")
    assert dataset_loader.verify_checksum(target, None) and dataset_loader.verify_checksum(target, "sha:1")


def test_an_unusable_partial_file_is_restarted(monkeypatch, tmp_path):
    serve(monkeypatch, lambda _r: httpx.Response(416))
    (tmp_path / "data.csv.part").write_bytes(b"junk")
    result = dataset_loader.stream_download_file("http://x", tmp_path / "data.csv")
    assert not result["resumed"]


@pytest.mark.parametrize("record_ok", [True, False])
def test_the_dataset_command_writes_a_manifest(monkeypatch, tmp_path, capsys, record_ok):
    specs = {name: {"url": f"http://z/{name}", "size": len(FILE), "checksum": checksum()}
             for name in ("metadata.csv", "FloodNet-data-export.csv")}
    monkeypatch.setattr(dataset_loader, "KNOWN_ZENODO_FILES", specs)

    def handler(request):
        if "api/records" in str(request.url):
            if not record_ok:
                return httpx.Response(500)
            entry = {"key": "metadata.csv", "links": {"self": "http://z/metadata.csv"}}
            return httpx.Response(200, json={"metadata": {"title": "T"}, "files": [entry, {"key": "other"}]})
        return httpx.Response(200, content=FILE)

    serve(monkeypatch, handler)
    monkeypatch.setattr(sys, "argv", ["load", "--raw-dir", str(tmp_path)])
    dataset_loader.main()
    manifest = json.loads((tmp_path / "dataset_manifest.json").read_text(encoding="utf-8"))
    assert set(manifest["files"]) == set(specs)
    assert "header/sample" in capsys.readouterr().out
