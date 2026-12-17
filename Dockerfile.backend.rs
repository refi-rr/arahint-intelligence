# Stage 1: Build optimized low-RAM Rust Forge + Axum binary (run in GitHub Actions CI, NOT on low-RAM VPS)
FROM rust:1-bookworm AS builder

WORKDIR /build

# Cache dependencies first
COPY backend-rs/Cargo.toml backend-rs/forge.toml ./
COPY backend-rs/migrations ./migrations
RUN mkdir -p src && echo "fn main() {}" > src/main.rs \
  && cargo build --release || true \
  && rm -rf src

# Build full Rust backend binary
COPY backend-rs/src ./src
RUN touch src/main.rs && cargo build --release

# Stage 2: Slim Debian runtime + Python 3 libraries for ephemeral OpenWebUI tool execution (~20-45 MB idle RSS)
FROM debian:bookworm-slim

ARG OS_PATCH_DATE=2026-12-16
RUN echo "OS patch epoch: ${OS_PATCH_DATE}" \
  && apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get dist-upgrade -y \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl \
    python3 python3-numpy python3-pandas python3-scipy python3-bs4 python3-lxml \
    python3-dateutil python3-tz python3-dnspython python3-plotly python3-yaml \
    python3-jinja2 python3-tabulate python3-tenacity python3-cachetools \
    python3-markdown python3-typing-extensions python3-urllib3 python3-openpyxl \
    python3-regex python3-packaging python3-cryptography python3-jwt python3-jsonschema \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --shell /usr/sbin/nologin arahint

WORKDIR /app

COPY --from=builder /build/target/release/arahint-backend /app/arahint-backend
COPY backend-rs/forge.toml /app/forge.toml
COPY backend-rs/migrations /app/migrations
COPY backend-rs/scripts /app/scripts

RUN mkdir -p /app/data/uploads \
  && chown -R arahint:arahint /app

ENV PORT=3000
ENV DATA_DIR=/app/data
ENV RUST_LOG=info

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["curl", "-fsS", "http://127.0.0.1:3000/api/health"]

USER arahint

CMD ["/app/arahint-backend"]
