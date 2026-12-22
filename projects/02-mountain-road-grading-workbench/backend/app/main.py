from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import router

app = FastAPI(
    title="山地校园规划示范区 · AI-Native 空间约束 CIM 引擎",
    version="2.0.0",
    description="轻量级微 CIM 道路竖向仿真底座：四维多物理场耦合 + 60fps 凸帕累托流形 + 实时弹性雕塑 + 意图编译",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)
