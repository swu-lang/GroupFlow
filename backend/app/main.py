from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.api.health import router as health_router
from app.api.auth import router as auth_router
from app.api.projects import router as project_router
from app.core.config import ROOT_DIR
from app.db.session import engine


@asynccontextmanager
async def lifespan(app: FastAPI):
    yield
    engine.dispose()


app = FastAPI(title="GroupFlow API", version="0.1.0", lifespan=lifespan)
app.include_router(health_router)
app.include_router(auth_router)
app.include_router(project_router)

# Register API routes first so the root static mount cannot shadow them.
app.mount("/", StaticFiles(directory=ROOT_DIR / "frontend", html=True), name="frontend")
