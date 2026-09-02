FROM python:3.13.7-slim-bookworm

RUN apt-get update \
    && apt-get install --no-install-recommends --yes ffmpeg=7:5.1.7-0+deb12u1 \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 10001 inspector
WORKDIR /app
COPY --chown=inspector:inspector inspector.py /app/inspector.py
USER inspector
EXPOSE 8080
CMD ["python3", "/app/inspector.py"]
