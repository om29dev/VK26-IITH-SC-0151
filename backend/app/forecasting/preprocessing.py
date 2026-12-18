"""
Chunked preprocessing pipeline for the NYU FloodNet/FloodSense CSV dataset.
Parses UTC timestamps, cleans invalid readings while preserving genuine zeros,
groups strictly by deployment_id, and resamples to 5-minute median intervals
without interpolating across long missing gaps.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Dict, List, Tuple

import pandas as pd

from app.forecasting.dataset_loader import DEFAULT_PROCESSED_DIR, iter_floodnet_chunks

logger = logging.getLogger("forecasting.preprocessing")

MAX_PLAUSIBLE_DEPTH_MM = 5000.0  # 500 cm physical street-level sensor ceiling


def clean_raw_chunk(chunk: pd.DataFrame) -> pd.DataFrame:
    """
    Cleans a single raw FloodNet chunk:
    - Parses UTC timestamps
    - Filters out explicit error flags and non-numeric/negative/implausible depths
    - Preserves genuine 0.0 mm flood readings
    - Converts depth_proc_mm -> depth_cm
    """
    required = {"time", "deployment_id", "depth_proc_mm"}
    if not required.issubset(chunk.columns):
        missing = required - set(chunk.columns)
        raise ValueError(f"Missing required FloodNet columns: {sorted(missing)}")

    df = chunk.copy()
    df["time"] = pd.to_datetime(df["time"], utc=True, errors="coerce")
    df["deployment_id"] = df["deployment_id"].astype(str).str.strip()
    df["depth_proc_mm"] = pd.to_numeric(df["depth_proc_mm"], errors="coerce")

    mask = (
        df["time"].notna()
        & df["deployment_id"].ne("")
        & df["deployment_id"].ne("nan")
        & df["depth_proc_mm"].notna()
        & (df["depth_proc_mm"] >= 0.0)
        & (df["depth_proc_mm"] <= MAX_PLAUSIBLE_DEPTH_MM)
    )

    if "error_flag" in df.columns:
        err = pd.to_numeric(df["error_flag"], errors="coerce")
        mask &= err.isna() | (err == 0.0)

    cleaned = df.loc[mask, ["deployment_id", "time", "depth_proc_mm"]].copy()
    cleaned["depth_cm"] = (cleaned["depth_proc_mm"] / 10.0).astype("float32")
    return cleaned[["deployment_id", "time", "depth_cm"]]


def resample_deployment_5min(
    df_dep: pd.DataFrame,
    max_short_gap_buckets: int = 0,
) -> pd.DataFrame:
    """
    Sorts a single deployment chronologically, drops duplicate timestamps, and
    resamples observations to 5-minute UTC buckets using the median.
    Does not interpolate across long missing gaps (by default max_short_gap_buckets=0).
    Each bucket also keeps its last and maximum observation for intra-window features.
    """
    columns = ["deployment_id", "bucket_utc", "depth_cm", "last_obs_cm", "max_obs_cm"]
    if df_dep.empty:
        return pd.DataFrame(columns=columns)

    dep_id = str(df_dep["deployment_id"].iloc[0])
    ordered = (
        df_dep.sort_values("time")
        .drop_duplicates(subset=["time"], keep="last")
        .copy()
    )
    ordered["bucket_utc"] = ordered["time"].dt.floor("5min")
    grouped = (
        ordered.groupby("bucket_utc", as_index=False)
        .agg(depth_cm=("depth_cm", "median"), last_obs_cm=("depth_cm", "last"), max_obs_cm=("depth_cm", "max"))
        .sort_values("bucket_utc")
    )

    if max_short_gap_buckets > 0 and len(grouped) > 1:
        full_idx = pd.date_range(
            start=grouped["bucket_utc"].iloc[0],
            end=grouped["bucket_utc"].iloc[-1],
            freq="5min",
            tz="UTC",
        )
        reindexed = grouped.set_index("bucket_utc").reindex(full_idx)
        reindexed = reindexed.interpolate(method="linear", limit=max_short_gap_buckets, limit_area="inside")
        grouped = reindexed.dropna().rename_axis("bucket_utc").reset_index()

    grouped["deployment_id"] = dep_id
    return grouped[columns]


def preprocess_floodnet_csv(
    raw_csv_path: Path,
    processed_dir: Path = DEFAULT_PROCESSED_DIR,
    chunksize: int = 250_000,
    max_short_gap_buckets: int = 0,
) -> Tuple[pd.DataFrame, Dict[str, object]]:
    """
    Streams the full 1.7 GB FloodNet CSV in chunks, reduces each chunk to compact
    (deployment_id, bucket_utc, depth_cm) records, and aggregates per deployment.
    Never loads raw 68-column rows into memory all at once.
    """
    processed_dir.mkdir(parents=True, exist_ok=True)
    header_cols = list(pd.read_csv(raw_csv_path, nrows=0).columns)
    usecols = [c for c in ("time", "deployment_id", "depth_proc_mm", "error_flag") if c in header_cols]

    raw_rows_total = 0
    valid_rows_total = 0
    chunk_summaries: List[pd.DataFrame] = []

    for idx, chunk in enumerate(iter_floodnet_chunks(raw_csv_path, chunksize=chunksize, usecols=usecols), start=1):
        raw_rows_total += len(chunk)
        cleaned = clean_raw_chunk(chunk)
        valid_rows_total += len(cleaned)
        if not cleaned.empty:
            cleaned["bucket_utc"] = cleaned["time"].dt.floor("5min")
            # Keep raw cleaned records? For exact median across chunk boundaries when a
            # 5-min bucket spans two chunks, keep sorted deduplicated minimal rows:
            # 3 columns (dep_id, epoch_s, depth_cm) is ~12 bytes/row.
            chunk_summaries.append(cleaned[["deployment_id", "time", "depth_cm"]])
        if idx % 10 == 0:
            logger.info(f"Processed {raw_rows_total:,} raw rows ({valid_rows_total:,} valid)...")

    if not chunk_summaries:
        raise ValueError(f"No valid FloodNet observations found in {raw_csv_path}")

    combined = pd.concat(chunk_summaries, axis=0, ignore_index=True)
    del chunk_summaries

    resampled_parts: List[pd.DataFrame] = []
    deployment_stats: Dict[str, Dict[str, object]] = {}

    for dep_id, grp in combined.groupby("deployment_id", sort=True):
        res = resample_deployment_5min(grp, max_short_gap_buckets=max_short_gap_buckets)
        if res.empty:
            continue
        resampled_parts.append(res)
        deployment_stats[str(dep_id)] = {
            "raw_valid_observations": int(len(grp)),
            "resampled_5m_buckets": int(len(res)),
            "start_utc": res["bucket_utc"].iloc[0].isoformat(),
            "end_utc": res["bucket_utc"].iloc[-1].isoformat(),
            "min_depth_cm": round(float(res["depth_cm"].min()), 2),
            "max_depth_cm": round(float(res["depth_cm"].max()), 2),
            "nonzero_buckets": int((res["depth_cm"] > 0.0).sum()),
        }

    resampled_all = pd.concat(resampled_parts, axis=0, ignore_index=True)
    out_csv = processed_dir / "floodnet_5min_resampled.csv"
    resampled_all.to_csv(out_csv, index=False)

    summary = {
        "raw_csv_path": str(raw_csv_path),
        "processed_csv_path": str(out_csv),
        "raw_rows_total": int(raw_rows_total),
        "valid_rows_total": int(valid_rows_total),
        "resampled_5m_rows": int(len(resampled_all)),
        "deployment_count": int(len(deployment_stats)),
        "min_depth_cm": round(float(resampled_all["depth_cm"].min()), 2),
        "max_depth_cm": round(float(resampled_all["depth_cm"].max()), 2),
        "nonzero_5m_buckets": int((resampled_all["depth_cm"] > 0.0).sum()),
        "start_utc": resampled_all["bucket_utc"].min().isoformat(),
        "end_utc": resampled_all["bucket_utc"].max().isoformat(),
        "deployments": deployment_stats,
    }
    return resampled_all, summary
