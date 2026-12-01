"""Database engine and session. SQLite locally, Neon Postgres in production."""
from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    pass


def _normalise(url: str) -> str:
    if url.startswith("postgres://"):
        return url.replace("postgres://", "postgresql+psycopg://", 1)
    if url.startswith("postgresql://"):
        return url.replace("postgresql://", "postgresql+psycopg://", 1)
    return url


def _make_engine(url: str):
    url = _normalise(url)
    if url.startswith("sqlite"):
        eng = create_engine(url, connect_args={"check_same_thread": False})

        @event.listens_for(eng, "connect")
        def _fk_on(dbapi_conn, _):  # pragma: no cover - trivial
            dbapi_conn.execute("PRAGMA foreign_keys=ON")

        return eng
    return create_engine(url, pool_pre_ping=True, pool_size=5, max_overflow=5)


engine = _make_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def is_postgres() -> bool:
    return engine.dialect.name == "postgresql"


# ------------------------------------------------------------------ read-only access
# The staff assistant reads data only through this engine. Three layers stop writes:
#  1. database: SQLite connections run with PRAGMA query_only; every Postgres transaction
#     starts with SET TRANSACTION READ ONLY and a statement timeout (both transaction-
#     scoped, so they are safe behind Neon's PgBouncer pooler);
#  2. ORM: a flush with pending changes raises before any SQL is sent;
#  3. a small separate pool, so the read-only path can never starve the main app.
READONLY_STATEMENT_TIMEOUT_MS = 4000


class ReadOnlyViolation(RuntimeError):
    pass


def _make_readonly_engine(url: str):
    url = _normalise(url)
    if url.startswith("sqlite"):
        eng = create_engine(url, connect_args={"check_same_thread": False})

        @event.listens_for(eng, "connect")
        def _query_only(dbapi_conn, _):  # pragma: no cover - trivial
            dbapi_conn.execute("PRAGMA query_only=ON")

        return eng
    return create_engine(url, pool_pre_ping=True, pool_size=2, max_overflow=2)


readonly_engine = _make_readonly_engine(get_settings().database_url)


class ReadOnlySession(Session):
    pass


@event.listens_for(ReadOnlySession, "after_begin")
def _readonly_txn(session, transaction, connection):
    if connection.dialect.name == "postgresql":
        connection.exec_driver_sql("SET TRANSACTION READ ONLY")
        connection.exec_driver_sql(
            f"SET LOCAL statement_timeout = {READONLY_STATEMENT_TIMEOUT_MS}")


@event.listens_for(ReadOnlySession, "before_flush")
def _no_writes(session, flush_context, instances):
    if session.new or session.dirty or session.deleted:
        raise ReadOnlyViolation("read-only session: writes are not allowed")


ReadOnlySessionLocal = sessionmaker(bind=readonly_engine, class_=ReadOnlySession,
                                    autoflush=False, expire_on_commit=False)
