"""Make the mixed quantization config visible to every mlc_llm CLI process."""

import mixed_quant  # noqa: F401  (registers QUANTIZATION["q4e8f16_1"])
