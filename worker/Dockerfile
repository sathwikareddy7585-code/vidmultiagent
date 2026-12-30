FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv git curl \
    && rm -rf /var/lib/apt/lists/*

RUN pip3 install --break-system-packages fastapi uvicorn pydantic pytest httpx

WORKDIR /worker
COPY server.mjs /worker/server.mjs

RUN useradd -m -u 1001 sandbox && mkdir -p /workspaces && chown -R sandbox:sandbox /workspaces /worker
USER sandbox

ENV PORT=4100
ENV WORKER_WORKSPACE_ROOT=/workspaces

EXPOSE 4100 8100-8600
CMD ["node", "server.mjs"]
