# Third-party notices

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
