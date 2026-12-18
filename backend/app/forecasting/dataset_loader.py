"""
Zenodo dataset downloader and chunked CSV reader for NYU FloodNet/FloodSense (DOI: 10.5281/zenodo.7245376).
Streams large files safely to disk with HTTP Range resume support and MD5 verification.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import logging
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

import httpx
import pandas as pd

logger = logging.getLogger("forecasting.dataset_loader")

ZENODO_RECORD_ID = "7245376"
ZENODO_RECORD_API = f"https://zenodo.org/api/records/{ZENODO_RECORD_ID}"
ZENODO_RECORD_URL = f"https://zenodo.org/records/{ZENODO_RECORD_ID}"
DATASET_DOI = "10.5281/zenodo.7245376"
DATASET_LICENSE = "CC BY 4.0"
DATASET_ATTRIBUTION = (
    "Challagonda, P., Mydlarz, C., Henaff, E., & Silverman, A. (2022). "
    "FloodSense street sign mounted flood depth sensor [Data set]. Zenodo. "
    "https://doi.org/10.5281/zenodo.7245376 (CC BY 4.0)."
)

BACKEND_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_RAW_DIR = BACKEND_ROOT / "data" / "floodcast" / "raw"
DEFAULT_PROCESSED_DIR = BACKEND_ROOT / "data" / "floodcast" / "processed"

KNOWN_ZENODO_FILES: Dict[str, Dict[str, Any]] = {
    "metadata.csv": {
        "url": f"https://zenodo.org/api/records/{ZENODO_RECORD_ID}/files/metadata.csv/content",
        "size": 2436,
        "checksum": "md5:ca9f6cbe3961995394ae2f24e0c3721c",
    },
    "FloodNet-data-export.csv": {
        "url": f"https://zenodo.org/api/records/{ZENODO_RECORD_ID}/files/FloodNet-data-export.csv/content",
        "size": 1736253392,
        "checksum": "md5:48a98eae1629165928a51c1f3552a7e9",
    },
}


def compute_md5(file_path: Path, chunk_bytes: int = 8 * 1024 * 1024) -> str:
    digest = hashlib.md5()
    with open(file_path, "rb") as f:
        while True:
            block = f.read(chunk_bytes)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def verify_checksum(file_path: Path, expected_checksum: Optional[str]) -> bool:
    if not expected_checksum:
        return True
    algo, _, expected_hex = expected_checksum.partition(":")
    if algo.lower() != "md5" or not expected_hex:
        return True
    actual = compute_md5(file_path)
    return actual.lower() == expected_hex.lower()


def fetch_zenodo_record_metadata(timeout_sec: float = 30.0) -> Dict[str, Any]:
    """Queries the official Zenodo record API for file URLs, sizes, and checksums."""
    with httpx.Client(timeout=timeout_sec, follow_redirects=True) as client:
        resp = client.get(ZENODO_RECORD_API)
        resp.raise_for_status()
        return resp.json()


def stream_download_file(
    url: str,
    dest_path: Path,
    expected_size: Optional[int] = None,
    expected_checksum: Optional[str] = None,
    force: bool = False,
    chunk_bytes: int = 4 * 1024 * 1024,
) -> Dict[str, Any]:
    """Downloads a file via HTTP streaming with Range resume and MD5 integrity check."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = dest_path.with_suffix(dest_path.suffix + ".part")

    if dest_path.exists() and not force:
        if expected_size is None or dest_path.stat().st_size == expected_size:
            if verify_checksum(dest_path, expected_checksum):
                logger.info(f"Verified existing file: {dest_path}")
                return {
                    "path": str(dest_path),
                    "size_bytes": dest_path.stat().st_size,
                    "checksum": expected_checksum,
                    "verified": True,
                    "resumed": False,
                }
            logger.warning(f"Checksum mismatch on existing {dest_path}; re-downloading.")

    existing_bytes = part_path.stat().st_size if (part_path.exists() and not force) else 0
    headers: Dict[str, str] = {}
    if existing_bytes > 0:
        headers["Range"] = f"bytes={existing_bytes}-"
        logger.info(f"Resuming {dest_path.name} from byte {existing_bytes}...")
    else:
        logger.info(f"Streaming download {dest_path.name} from {url}...")

    with httpx.Client(timeout=httpx.Timeout(60.0, read=120.0), follow_redirects=True) as client:
        with client.stream("GET", url, headers=headers) as resp:
            if resp.status_code == 416 and part_path.exists():
                existing_bytes = 0
                part_path.unlink(missing_ok=True)
            else:
                resp.raise_for_status()

            mode = "ab" if (resp.status_code == 206 and existing_bytes > 0) else "wb"
            bytes_written = existing_bytes if mode == "ab" else 0
            last_logged_mb = bytes_written // (100 * 1024 * 1024)

            with open(part_path, mode) as f:
                for chunk in resp.iter_bytes(chunk_size=chunk_bytes):
                    if not chunk:
                        continue
                    f.write(chunk)
                    bytes_written += len(chunk)
                    current_mb_bucket = bytes_written // (100 * 1024 * 1024)
                    if current_mb_bucket > last_logged_mb:
                        last_logged_mb = current_mb_bucket
                        total_mb = (expected_size / (1024 * 1024)) if expected_size else 0
                        logger.info(
                            f"Downloaded {bytes_written / (1024 * 1024):.1f} MB"
                            + (f" / {total_mb:.1f} MB" if total_mb else "")
                        )

    if not verify_checksum(part_path, expected_checksum):
        raise ValueError(f"Checksum verification failed for downloaded file {part_path}")

    if dest_path.exists():
        dest_path.unlink()
    part_path.rename(dest_path)

    return {
        "path": str(dest_path),
        "size_bytes": dest_path.stat().st_size,
        "checksum": expected_checksum,
        "verified": True,
        "resumed": existing_bytes > 0,
    }


def download_floodnet_dataset(
    raw_dir: Path = DEFAULT_RAW_DIR,
    force: bool = False,
) -> Dict[str, Any]:
    """Fetches metadata from Zenodo and downloads FloodNet CSV assets with provenance manifest."""
    raw_dir.mkdir(parents=True, exist_ok=True)
    file_specs = dict(KNOWN_ZENODO_FILES)
    record_description = "FloodSense street sign mounted flood depth sensor dataset"
    try:
        record = fetch_zenodo_record_metadata()
        record_description = record.get("metadata", {}).get("title", record_description)
        for f_entry in record.get("files", []):
            key = f_entry.get("key")
            if key in file_specs:
                file_specs[key] = {
                    "url": f_entry.get("links", {}).get("self", file_specs[key]["url"]),
                    "size": f_entry.get("size", file_specs[key]["size"]),
                    "checksum": f_entry.get("checksum", file_specs[key]["checksum"]),
                }
    except Exception as exc:
        logger.warning(f"Zenodo API metadata lookup failed ({exc}); using pinned Zenodo URLs.")

    results: Dict[str, Any] = {}
    for filename, spec in file_specs.items():
        results[filename] = stream_download_file(
            url=spec["url"],
            dest_path=raw_dir / filename,
            expected_size=spec.get("size"),
            expected_checksum=spec.get("checksum"),
            force=force,
        )

    manifest = {
        "doi": DATASET_DOI,
        "source_url": ZENODO_RECORD_URL,
        "api_url": ZENODO_RECORD_API,
        "license": DATASET_LICENSE,
        "attribution": DATASET_ATTRIBUTION,
        "description": record_description,
        "downloaded_at_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "files": results,
    }
    manifest_path = raw_dir / "dataset_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def inspect_raw_csv(
    csv_path: Path,
    sample_rows: int = 20_000,
) -> Dict[str, Any]:
    """Inspects headers, sample rows, missing rates, and deployment coverage without loading full file."""
    preview = pd.read_csv(csv_path, nrows=sample_rows)
    return {
        "path": str(csv_path),
        "columns": list(preview.columns),
        "dtypes": {col: str(dtype) for col, dtype in preview.dtypes.items()},
        "sample_rows_inspected": int(len(preview)),
        "null_counts_in_sample": {col: int(cnt) for col, cnt in preview.isna().sum().items()},
        "sample_head": preview.head(5).to_dict(orient="records"),
    }


def iter_floodnet_chunks(
    csv_path: Path,
    chunksize: int = 250_000,
    usecols: Optional[List[str]] = None,
) -> Iterator[pd.DataFrame]:
    """Yields bounded DataFrame chunks from the 1.7 GB FloodNet CSV without loading it into RAM."""
    return pd.read_csv(csv_path, chunksize=chunksize, usecols=usecols, low_memory=False)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    parser = argparse.ArgumentParser(description="Download and inspect NYU FloodNet Zenodo dataset.")
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    parser.add_argument("--force", action="store_true", help="Re-download even if checksum matches.")
    parser.add_argument("--inspect-only", action="store_true", help="Inspect existing local CSVs only.")
    args = parser.parse_args()

    if not args.inspect_only:
        manifest = download_floodnet_dataset(raw_dir=args.raw_dir, force=args.force)
        print(json.dumps({"manifest": manifest}, indent=2))

    data_csv = args.raw_dir / "FloodNet-data-export.csv"
    meta_csv = args.raw_dir / "metadata.csv"
    if meta_csv.exists():
        print("metadata.csv summary:")
        print(json.dumps(inspect_raw_csv(meta_csv, sample_rows=500), indent=2, default=str))
    if data_csv.exists():
        print("FloodNet-data-export.csv header/sample:")
        print(json.dumps(inspect_raw_csv(data_csv, sample_rows=10_000), indent=2, default=str))


if __name__ == "__main__":
    main()
