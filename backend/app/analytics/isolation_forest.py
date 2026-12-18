from collections import deque
from typing import Any, Deque, Dict, List
import numpy as np
from sklearn.ensemble import IsolationForest

# Minimum realistic physical jitter per feature [voltage, water_depth, rise_rate, upright_flag]
_FEATURE_NOISE_FLOOR = np.array([0.05, 0.2, 0.05, 0.05], dtype=float)


class PoleIsolationForestBank:
    """
    Per-pole unsupervised anomaly detector backed by scikit-learn IsolationForest.
    Extracts active electrical, water submersion, and tilt kinematics features and
    re-fits incrementally over a bounded sliding window.
    """

    def __init__(self, window_size: int = 150, min_samples: int = 20, fit_every: int = 10, contamination: float = 0.05):
        self.window_size = window_size
        self.min_samples = min_samples
        self.fit_every = fit_every
        self.contamination = contamination
        self._windows: Dict[int, Deque[List[float]]] = {}
        self._models: Dict[int, IsolationForest] = {}
        self._counts: Dict[int, int] = {}

    @staticmethod
    def _extract_features(packet: Dict[str, Any]) -> List[float]:
        def num(key: str, default: float = 0.0) -> float:
            val = packet.get(key)
            return float(val) if val is not None else default

        is_upright = packet.get("is_upright")
        upright_flag = 1.0 if is_upright is not False else 0.0
        return [
            num("voltage", 0.0),
            num("water_depth", 0.0),
            num("rise_rate", 0.0),
            upright_flag,
        ]

    @staticmethod
    def _stabilize_constant_channels(matrix: np.ndarray) -> np.ndarray:
        """
        Adds deterministic sub-LSB noise to channels with zero variance so
        IsolationForest forms valid split bounds around flat sensor baselines.
        """
        stds = np.std(matrix, axis=0)
        if np.all(stds > 1e-6):
            return matrix
        rng = np.random.default_rng(42)
        stabilized = matrix.copy()
        for col_idx, std in enumerate(stds):
            if std <= 1e-6:
                stabilized[:, col_idx] += rng.normal(0.0, _FEATURE_NOISE_FLOOR[col_idx], size=matrix.shape[0])
        return stabilized

    def _fit_model(self, pole_id: int):
        matrix = np.array(self._windows[pole_id], dtype=float)
        fit_data = self._stabilize_constant_channels(matrix)
        model = IsolationForest(
            n_estimators=50,
            contamination=self.contamination,
            random_state=42,
        )
        model.fit(fit_data)
        self._models[pole_id] = model

    def score_packet(self, pole_id: int, packet: Dict[str, Any]) -> Dict[str, Any]:
        """Scores a normalized packet against the pole's fitted IsolationForest."""
        features = self._extract_features(packet)
        if pole_id not in self._windows:
            self._windows[pole_id] = deque(maxlen=self.window_size)
            self._counts[pole_id] = 0

        window = self._windows[pole_id]
        model = self._models.get(pole_id)

        if model is None and len(window) >= self.min_samples:
            self._fit_model(pole_id)
            model = self._models.get(pole_id)

        if model is None:
            window.append(features)
            self._counts[pole_id] += 1
            if len(window) >= self.min_samples:
                self._fit_model(pole_id)
            return {
                "anomaly_score": 0.0,
                "is_anomaly": False,
                "fitted": pole_id in self._models,
                "samples": len(window),
            }

        sample = np.array([features], dtype=float)
        pred = int(model.predict(sample)[0])
        raw_score = float(model.decision_function(sample)[0])
        risk_score = round(float(np.clip(0.5 - raw_score, 0.0, 1.0)), 3)

        window.append(features)
        self._counts[pole_id] += 1
        if self._counts[pole_id] % self.fit_every == 0:
            self._fit_model(pole_id)

        return {
            "anomaly_score": risk_score,
            "is_anomaly": pred == -1,
            "fitted": True,
            "samples": len(window),
        }
