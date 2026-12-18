# Third-party notices

## Thinking Orbs

The orb in the Windows pill (`scripts/banner.ps1`, class `OrbEngine`) is a C# port of the geometry of Thinking Orbs.

- Source: https://github.com/Jakubantalik/Libraries.dev (`packages/thinking-orbs`, https://libraries.dev)
- License: MIT

```
MIT License

Copyright (c) 2026 Jakub Antalik

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Speech model for `clawdcursor realtime`

This model is not part of clawdcursor's own files: `clawdcursor realtime` downloads it into `~/.clawdcursor/voice/models` (in a terminal after a one-time consent; with no terminal only with `--yes`). It also hears the wake word "hey realtime".

### NVIDIA Parakeet TDT 0.6B v3

Speech recognition uses NVIDIA Parakeet TDT 0.6B v3, converted to ONNX (int8) by the sherpa-onnx project.

- Original model: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3 (by NVIDIA)
- Converted model: https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`)
- License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/), as stated on the model card. Attribution: "NVIDIA Parakeet TDT 0.6B v3, (c) NVIDIA, licensed CC-BY-4.0; converted to ONNX int8 by sherpa-onnx". The model was changed (converted and quantized); that is the only change.

### NVIDIA Parakeet TDT-CTC 110M (English)

Realtime may instead download NVIDIA Parakeet 110M (English only), converted to ONNX (int8) by the sherpa-onnx project, when the default model is too slow on a computer with an English system language, or when you pick it in the pill menu.

- Original model: https://huggingface.co/nvidia/parakeet-tdt_ctc-110m (by NVIDIA)
- Converted model: https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models (`sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8`)
- License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/), as stated on the model card. Attribution: "NVIDIA Parakeet TDT-CTC 110M, (c) NVIDIA, licensed CC-BY-4.0; converted to ONNX int8 by sherpa-onnx". The model was changed (converted and quantized); that is the only change.
