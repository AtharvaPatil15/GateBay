# Plate reader. Build from the repository root:  docker build -f services/reader/Dockerfile -t gatebay-reader .
# WITH_AWIROS=0 leaves out PaddlePaddle and the Indian-plate model (about 150 MB of weights plus the framework).
# Versions are the ones the accuracy report was measured with (docs/data-sources.md).
FROM python:3.12-slim-bookworm
ARG WITH_AWIROS=1
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir "fast-alpr[onnx]==0.4.0" fast-plate-ocr==1.1.0 open-image-models==0.6.0 \
      onnxruntime==1.32.0 numpy==2.5.5 pillow==13.0.0 opencv-python-headless==5.1.0.95
RUN if [ "$WITH_AWIROS" = "1" ]; then pip install --no-cache-dir paddlepaddle==3.3.1 safetensors==0.8.0 \
      huggingface_hub==2.8.0 scikit-image==0.26.0 shapely==2.2.0 pyclipper==1.4.0 pyyaml tqdm requests; fi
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
