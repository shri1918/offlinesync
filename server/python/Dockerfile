# syntax=docker/dockerfile:1
# OfflineSync reference server. Build from server/python:  docker build -t offlinesync-server .

FROM python:3.13-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.14 /uv /bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
# Dependencies first (cached layer), then the project itself, installed non-editable into the venv.
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.13-slim
RUN useradd --system --uid 10001 --no-create-home offlinesync
COPY --from=build /app/.venv /app/.venv
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    OFFLINESYNC_CONFIG=/config/offlinesync.toml
USER offlinesync
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=2)"]
ENTRYPOINT ["offlinesync-server"]
CMD ["serve", "--host", "0.0.0.0", "--port", "8000"]
