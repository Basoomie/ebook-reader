"""Download the experiment's vision-language models into /models/hf (HF cache), one at a time, logging progress."""
import sys, time
from huggingface_hub import snapshot_download
for repo in sys.argv[1:]:
    t0 = time.time()
    p = snapshot_download(repo, allow_patterns=['*.json', '*.safetensors', '*.py', '*.txt', '*.model', '*.jinja', '*.tiktoken'])
    print(f'DONE {repo} {round(time.time()-t0)}s {p}', flush=True)
print('ALL FETCHED', flush=True)
