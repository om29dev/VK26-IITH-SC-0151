from typing import Awaitable, Callable

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.protocols.stream_source import STREAMS, stream_selector


class StreamRequest(BaseModel):
    stream: str


def create_stream_router(on_change: Callable[[str], Awaitable[None]]):
    router = APIRouter(prefix="/api/stream", tags=["stream"])

    @router.get("")
    async def get_stream():
        return {"stream": stream_selector.active, "available": list(STREAMS)}

    @router.post("")
    async def select_stream(req: StreamRequest):
        """Switches the one stream that feeds analytics, storage and the dashboard."""
        previous = stream_selector.active
        try:
            stream = stream_selector.select(req.stream.strip().lower())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if stream != previous:
            await on_change(stream)
        return {"stream": stream, "available": list(STREAMS)}

    return router
