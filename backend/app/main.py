"""CareGuard AI FastAPI application."""
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import __version__, errors
from app.config import get_settings
from app.ml import predict
from app.routes import (
    admin,
    analytics,
    audit,
    auth,
    coordination,
    encounters,
    health,
    model,
    predictions,
    reviews,
)
from app.state import runtime

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("careguard")


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Load ML artifacts once; the app still starts without them (Brief shows
    # "score unavailable" rather than failing — spec §5 U08 failure state).
    try:
        predict.load()
        runtime.rss_after_model_load_mb = predict.rss_mb()
        log.info("model loaded, rss=%.1f MB", runtime.rss_after_model_load_mb)
    except predict.ModelUnavailable as exc:
        log.warning("starting without model: %s", exc)
    yield


def create_app() -> FastAPI:
    s = get_settings()
    app = FastAPI(title="CareGuard AI", version=__version__, lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=s.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    errors.install(app)
    for r in (health, auth, predictions, model, audit, encounters, reviews, coordination,
              admin, analytics):
        app.include_router(r.router)
    return app


app = create_app()
