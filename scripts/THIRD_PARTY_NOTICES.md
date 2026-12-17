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

## Speech models for `clawdcursor realtime`

These models are not part of clawdcursor's own files: `clawdcursor realtime` downloads them, after you say yes, into `~/.clawdcursor/voice/models`.

### NVIDIA Parakeet TDT 0.6B v3

Speech recognition uses NVIDIA Parakeet TDT 0.6B v3, converted to ONNX (int8) by the sherpa-onnx project.

- Original model: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3 (by NVIDIA)
- Converted model: https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`)
- License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/), as stated on the model card. Attribution: "NVIDIA Parakeet TDT 0.6B v3, (c) NVIDIA, licensed CC-BY-4.0; converted to ONNX int8 by sherpa-onnx". The model was changed (converted and quantized); that is the only change.

### Keyword spotter (the wake word)

The wake word "hey realtime" is found by the sherpa-onnx keyword-spotting model `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`.

- Source: https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models
- License: Apache-2.0 (https://www.apache.org/licenses/LICENSE-2.0)
