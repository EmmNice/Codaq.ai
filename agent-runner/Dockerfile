# Runtime for the SDK build engine. NOT yet built or run: see docs/sdk-big-build.md.
# Build from the repository root:
#   docker build -f agent-runner/Dockerfile --build-arg SDK_VERSION=<exact version> .
FROM node:22-slim
ARG SDK_VERSION
RUN test -n "$SDK_VERSION"
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
COPY infra/package.json ./infra/package.json
RUN npm ci --workspace @codaq/api --include-workspace-root && npm run build -w @codaq/core
RUN npm install --no-save "@anthropic-ai/claude-agent-sdk@${SDK_VERSION}"
RUN useradd --create-home runner && mkdir /work && chown runner /work
USER runner
# The entry point that takes a job from the worker is still to be written (docs/sdk-big-build.md).
CMD ["node", "-e", "console.error('no job entry point yet'); process.exit(1)"]
