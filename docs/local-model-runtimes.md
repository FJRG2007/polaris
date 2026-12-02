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
4. "Runs on" is the fastest of the runtimes Polaris installed on that machine:
   llama.cpp, then Ollama, on a server (an administrator overrides it per model
   in the model's settings, "Engine"); Ollama on a computer paired through the
   desktop app, which installs Ollama's portable build itself.

The grade and speed on the screen are computed on the cards that the runtime
which runs the model can actually use, so an AMD card does not count for a
model Ollama runs.

## What Polaris installs, and what it does not yet

| Runtime | Server | Computer (desktop app) | Why not yet |
| --- | --- | --- | --- |
| llama.cpp | Yes, a `llama-server` per model (CUDA, ROCm, Vulkan, CPU builds) | No | The desktop runner installs one pinned runtime (Ollama); adding `llama-server` there needs a new runner feature and a desktop release |
| Ollama | Yes, the model server container | Yes | - |
| MLX | No | No | macOS only; needs a Python runtime the desktop app does not ship |
| vLLM, SGLang | No | No | Linux and NVIDIA first, several GB of CUDA dependencies, safetensors weights instead of the GGUF files this screen downloads; a faithful install is a separate project |
| TensorRT-LLM | No | No | Per-card engine builds |
| ExLlamaV3 | No | No | Its own weight format and Python stack |
| ComfyUI, whisper.cpp | No | No | A different kind of model: no chat answer to route Polar to |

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
