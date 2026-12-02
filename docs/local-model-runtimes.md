# Local model runtimes: which one runs a model fastest

Polar's local models screen picks a runtime per model and per machine
(`dashboard/apps/web/src/lib/polar/local-models/canirun/runtimes.ts`). This page
is the comparison behind those rules and what Polaris installs today. Ollama is
one option among several, not the default answer.

## The runtimes

| Runtime | Formats | Hardware | Strength | Weakness | Source |
| --- | --- | --- | --- | --- | --- |
| llama.cpp (`llama-server`) | GGUF, every quantization | NVIDIA (CUDA), AMD (ROCm, Vulkan), Intel (SYCL, Vulkan), Apple (Metal), any CPU | The reference GGUF engine: every quantization, partial GPU offload, flash attention, KV cache quantization, speculative decoding, an OpenAI-compatible server | One request at a time is its sweet spot; batching many users is weaker than vLLM or SGLang | https://github.com/ggml-org/llama.cpp |
| Ollama | GGUF (its registry and `hf.co/...`) | NVIDIA, AMD (ROCm builds), Apple, CPU | One-step install, model registry, load on demand | Wraps llama.cpp's engine with fewer knobs; its container image here is handed NVIDIA cards only | https://github.com/ollama/ollama |
| MLX / mlx-lm | MLX weights (4/8-bit), safetensors | Apple Silicon only | Built by Apple for its unified memory; usually the fastest way to run a model on a Mac | Apple only | https://github.com/ml-explore/mlx-lm |
| vLLM | safetensors, AWQ, GPTQ, FP8; GGUF experimental | NVIDIA first; AMD ROCm, Intel, TPU builds | PagedAttention and continuous batching: the highest throughput when many people use one model | Needs the whole model in GPU memory; heavy to install; GGUF support is partial | https://github.com/vllm-project/vllm, https://docs.vllm.ai |
| SGLang | safetensors, AWQ, GPTQ, FP8 | NVIDIA, AMD | RadixAttention prefix caching and batching, on par with or ahead of vLLM for agents and long shared prompts | Same constraints as vLLM | https://github.com/sgl-project/sglang |
| TensorRT-LLM | Compiled engines from safetensors | NVIDIA only | The fastest on NVIDIA data-center cards once an engine is built | Engines are built per model, per card and per settings; long build step | https://github.com/NVIDIA/TensorRT-LLM |
| ExLlamaV2 / V3 (TabbyAPI) | EXL2 / EXL3 | NVIDIA (CUDA), some ROCm | Very fast single-user generation on consumer NVIDIA cards, fine-grained bits per weight | Its own quantized format; one vendor in practice | https://github.com/turboderp-org/exllamav3, https://github.com/theroyallab/tabbyAPI |
| OpenVINO GenAI | OpenVINO IR (INT4/INT8) | Intel CPUs, iGPUs, Arc, NPUs | Intel's own runtime; uses Intel NPUs and iGPUs | Intel only; models are converted first | https://github.com/openvinotoolkit/openvino.genai |
| ONNX Runtime GenAI (DirectML, CUDA) | ONNX | Any DirectX 12 card on Windows, NVIDIA | Runs on any Windows GPU through DirectML | Fewer models published; slower than vendor-native engines | https://github.com/microsoft/onnxruntime-genai |
| ComfyUI / diffusers | safetensors, GGUF (via custom nodes) | NVIDIA, AMD, Apple, CPU | The standard engines for image and video diffusion models | A different kind of workload: no tokens, an iterative diffusion loop | https://github.com/comfyanonymous/ComfyUI, https://github.com/huggingface/diffusers |
| stable-diffusion.cpp | GGUF diffusion models | Same backends as llama.cpp | Diffusion in the llama.cpp family, no Python | Fewer model families than ComfyUI | https://github.com/leejet/stable-diffusion.cpp |
| whisper.cpp / faster-whisper | GGML / CTranslate2 | CPU, NVIDIA, Apple | Speech to text | Speech only | https://github.com/ggml-org/whisper.cpp, https://github.com/SYSTRAN/faster-whisper |

LM Studio itself runs two of these: llama.cpp for GGUF on every platform and MLX
on Apple Silicon (https://lmstudio.ai/docs/app/basics). That split is the
consensus of the projects above and of the r/LocalLLaMA community for one
person on one machine; vLLM and SGLang are the consensus once many people share
one model on NVIDIA cards.

## The rules Polaris applies

Per model and machine (`chooseRuntime`):

1. Image and video models: a diffusion engine (ComfyUI). Polaris does not install
   one yet, so the screen says so rather than offering an install that cannot run.
2. Speech models: whisper.cpp. Not installed by Polaris yet.
3. Text models:
   - Apple chip: MLX is the fastest; llama.cpp (Metal) or Ollama run it here.
   - AMD or Intel card: llama.cpp, the only engine here that uses those cards
     (Vulkan, ROCm). Ollama's container gets NVIDIA cards only, so on these
     machines it would run on the processor.
   - NVIDIA card: llama.cpp for one person at a time, with every GGUF setting.
   - No graphics card: llama.cpp on the processor.
4. "Runs on" is the fastest of the runtimes Polaris installs on that machine:
   llama.cpp, then Ollama. On a server an administrator overrides it per model
   in the model's settings ("Engine"). On a computer paired through the
   desktop app, the app installs Ollama's portable build, and from desktop
   0.1.166 (`local-runtime`) llama.cpp's own `llama-server` too; each model's
   row there has "Runs on" (Ollama or llama.cpp), Load and Unload. An older
   desktop is graded on Ollama alone and asked to update for the rest.

The grade and speed on the screen are computed on the cards that the runtime
which runs the model can actually use, so an AMD card does not count for a
model Ollama runs.

## What Polaris installs, and what it does not yet

| Runtime | Server | Computer (desktop app) | Why not yet |
| --- | --- | --- | --- |
| llama.cpp | Yes, a `llama-server` per model (CUDA, ROCm, Vulkan, CPU builds; the official `ghcr.io/ggml-org/llama.cpp` images, pinned by build tag and digest) | Yes, from desktop 0.1.166: the official release archive for the machine's card (CUDA 12, Vulkan, Metal, CPU), SHA-256 checked, running the GGUF file Ollama pulled | - |
| Ollama | Yes, the model server container | Yes | - |
| MLX | No | No | See "MLX on a Mac" below |
| vLLM, SGLang | No | No | See "vLLM and SGLang on a server" below |
| TensorRT-LLM | No | No | Per-card engine builds |
| ExLlamaV3 | No | No | Its own weight format and Python stack |
| ComfyUI | No | No | See "ComfyUI" below |
| whisper.cpp | No | No | Speech: no chat answer to route Polar to |

### MLX on a Mac

Evaluated for desktop 0.1.166 and left out, for these reasons:

- **The install.** `mlx-lm` is a Python package. A safe install is a pinned,
  checksum-verified `uv` binary, a python-build-standalone interpreter (which
  `uv python install` verifies against hashes compiled into `uv`), and
  `mlx-lm` with its whole dependency tree (`mlx`, `numpy`, `transformers`,
  `tokenizers`, `huggingface-hub`, `safetensors`, `sentencepiece`, `protobuf`,
  `jinja2`, `pyyaml`...) installed with `--require-hashes` from a lock compiled
  for `aarch64-apple-darwin`. That lock has to be regenerated and re-reviewed
  for every `mlx-lm` release, and none of it can be exercised from the
  Windows machine this is built on, so it would ship unrun.
- **The server.** `mlx_lm.server` says in its own documentation that it is not
  meant for production use and only implements basic security checks. It
  would listen on loopback only, but it is still the weakest component this
  app would start.
- **The weights.** MLX runs its own format (`mlx-community/...` repositories),
  not the GGUF files Ollama pulls, so it also needs a second download path
  with its own resume and verification.

Until then a Mac runs GGUF on llama.cpp's Metal build or on Ollama, both
installed by the app, and the screen still names MLX as the fastest option
there.

### vLLM and SGLang on a server

Not installed yet. Both are the right engines for many people on one model on
NVIDIA cards, and both have official images (`vllm/vllm-openai` from the vLLM
project, `lmsysorg/sglang` from the SGLang project). What a faithful install
needs, and why it is a round of its own:

- safetensors weights: a Hugging Face snapshot download of every file of a
  repository (resumable, each file checked against the SHA-256 the Hub
  publishes for LFS files, with a disk check for the whole snapshot before
  starting), next to the single-file GGUF downloads this screen has;
- a runner per model, like `llama.ts`, with the whole model in GPU memory as
  the fit rule (neither offloads layers to the processor the way llama.cpp
  does), `--gpu-memory-utilization`, tensor parallelism across cards, and the
  container's shared memory size;
- images of 10 GB or more that cannot be pulled or started on the machine
  this is built on (no Docker), so the container side would ship unexercised.

Until then "Engine" offers only the runtimes that run here (llama.cpp and
Ollama), and the screen names vLLM or SGLang only as the comparison.

### ComfyUI

Not installed. There is no official image, so the only acceptable one is
built in this repository's CI from ComfyUI's own source at a pinned commit and
published to the repository's ghcr like the other catalog images. That build
is straightforward, but Polaris has no screen or route that generates an image
or video with it yet, so it would publish an image nothing runs. It lands
with the image-generation work, not before.

## The grading method

The fit, speed, score and grade come from CanIRun.ai by Miguel Angel Duran
(midudev), MIT licensed (https://github.com/midudev/canirun.ai): usable memory
is 85% of VRAM (a tight fit to 110%, beyond that spilling into 70% of system
RAM), or 75% of unified memory, or 70% of system RAM; tokens per second are the
memory bandwidth over the bytes read per token, times 0.70 (0.65 on unified
memory), with a harmonic mean when part of the model sits in system RAM at
50 GB/s; image and video models get no tokens per second. The model list is
theirs, refreshed with `node scripts/refresh-canirun-models.mjs` in
`dashboard/apps/web`.
