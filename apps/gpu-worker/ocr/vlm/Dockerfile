# ttsu OCR image (manga part E, option 2): mokuro (comic-text-detector + manga-ocr) plus the two
# vision-language readers each bubble is read again with (Qwen3-VL-8B in 4 bits, PaddleOCR-VL), on
# the mokuro image's torch/CUDA stack. book.py runs the steps; models are mounted, never baked in.
# Built by `node main.js build-ocr` after ttsu-ocr-mokuro:1. Package versions as measured.
FROM ttsu-ocr-mokuro:1
RUN pip install --no-cache-dir accelerate==1.16.0 bitsandbytes==0.50.2 qwen-vl-utils==0.0.14 \
    einops==0.8.2 timm==1.0.31 \
  && pip freeze > /opt/ttsu/freeze-vlm.txt
COPY book.py fast_models.py /opt/ttsu/
ENV HF_HOME=/models/hf USE_HUB_KERNELS=NO HF_HUB_OFFLINE=1
LABEL org.opencontainers.image.title="ttsu-ocr" ttsu.pipeline="option-2"
ENTRYPOINT ["python", "/opt/ttsu/book.py"]
