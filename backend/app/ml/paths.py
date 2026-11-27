from pathlib import Path

ML_DIR = Path(__file__).resolve().parent
ARTIFACTS_DIR = ML_DIR / "artifacts"
DATA_DIR = ML_DIR.parent.parent / "data"  # backend/data, git-ignored

MODEL_PATH = ARTIFACTS_DIR / "model.joblib"
CALIBRATOR_PATH = ARTIFACTS_DIR / "calibrator.joblib"
METADATA_PATH = ARTIFACTS_DIR / "metadata.json"
THRESHOLD_TABLE_PATH = ARTIFACTS_DIR / "threshold_table.json"
REFERENCE_STATS_PATH = ARTIFACTS_DIR / "reference_stats.json"
NEIGHBOURS_PATH = ARTIFACTS_DIR / "neighbours.joblib"
TEST_PREDICTIONS_PATH = ARTIFACTS_DIR / "test_predictions.csv.gz"
SEED_POOL_PATH = ARTIFACTS_DIR / "seed_pool.csv.gz"
