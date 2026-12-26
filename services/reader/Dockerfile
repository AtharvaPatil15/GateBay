# Plate reader. Build from the repository root:  docker build -f services/reader/Dockerfile -t gatebay-reader .
# WITH_AWIROS=0 leaves out PaddlePaddle and the Indian-plate model (about 150 MB of weights plus the framework).
# Package versions are in the two requirements files, the ones the accuracy report was measured with.
# Python stays at a version that onnxruntime and paddlepaddle publish wheels for: check both before moving it.
FROM python:3.12-slim-bookworm
ARG WITH_AWIROS=1
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY services/reader/requirements*.txt /tmp/reader/
RUN pip install --no-cache-dir -r /tmp/reader/requirements-base.txt
RUN if [ "$WITH_AWIROS" = "1" ]; then pip install --no-cache-dir -r /tmp/reader/requirements.txt; fi
RUN useradd --create-home --uid 10001 reader
WORKDIR /app
COPY services/reader/*.py services/reader/
# Models are fetched at build time, at pinned versions: the running container has no internet.
RUN if [ "$WITH_AWIROS" = "1" ]; then python services/reader/fetch_models.py; fi
USER reader
ENV READER_AWIROS=${WITH_AWIROS} READER_HOST=0.0.0.0
RUN python -c "import sys; sys.path.insert(0, 'services/reader'); from engine import Engine; print(Engine().describe())"
EXPOSE 8090
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8090/health', timeout=4)"
CMD ["python", "services/reader/server.py"]
