"""Mixed-precision group quantization for MLC.

Embedding / LM-head weights use 4-bit groups (keeping the embedding shard under
GitHub's 100 MB file limit) while every transformer linear stays 8-bit. The
270M FunctionGemma model degrades badly when the linears are quantized to 4 or
3 bits, but its embedding is tolerant of 4 bits.
"""

from __future__ import annotations

from functools import partial
from typing import Any, List, Tuple

from tvm.relax.frontend import nn

from mlc_llm.loader import QuantizeMapping
from mlc_llm.nn import MixtralExperts
from mlc_llm.quantization.group_quantization import (
    GroupQuantize,
    GroupQuantizeEmbedding,
    GroupQuantizeLinear,
    GroupQuantizeMixtralExperts,
)
from mlc_llm.quantization.quantization import QUANTIZATION
from mlc_llm.quantization.utils import is_final_fc, is_moe_gate


class MixedGroupQuantize:
    """Uses one GroupQuantize config for linears and another for embeddings."""

    kind = "group-quant"

    def __init__(self, name: str, linear: GroupQuantize, embedding: GroupQuantize):
        self.name = name
        self.linear = linear
        self.embedding = embedding

    @property
    def model_dtype(self) -> str:
        return self.linear.model_dtype

    @property
    def linear_weight_layout(self) -> str:
        return self.linear.linear_weight_layout

    @property
    def quantize_final_fc(self) -> bool:
        return self.linear.quantize_final_fc

    @property
    def quantize_embedding(self) -> bool:
        return self.embedding.quantize_embedding

    @property
    def tensor_parallel_shards(self) -> int:
        return self.linear.tensor_parallel_shards

    @tensor_parallel_shards.setter
    def tensor_parallel_shards(self, value: int) -> None:
        self.linear.tensor_parallel_shards = value
        self.embedding.tensor_parallel_shards = value

    def quantize_weight(self, weight: Any, axis: int = -1, output_transpose: bool = False):
        return self.linear.quantize_weight(
            weight, axis=axis, output_transpose=output_transpose
        )

    def quantize_model(
        self,
        model: nn.Module,
        quant_map: QuantizeMapping,
        name_prefix: str,
    ) -> nn.Module:
        class _Mutator(nn.Mutator):
            def __init__(self, owner: MixedGroupQuantize, qmap: QuantizeMapping) -> None:
                super().__init__()
                self.owner = owner
                self.quant_map = qmap

            def visit_module(self, name: str, node: nn.Module) -> Any:
                if getattr(node, "no_quantization", False):
                    return node

                if (
                    isinstance(node, nn.Linear)
                    and (not is_final_fc(name) or self.owner.quantize_final_fc)
                    and not is_moe_gate(name, node)
                ):
                    cfg = self.owner.linear
                    weight_name = f"{name}.weight"
                    self.quant_map.param_map[weight_name] = [
                        f"{name}.q_weight",
                        f"{name}.q_scale",
                    ]
                    self.quant_map.map_func[weight_name] = partial(
                        cfg.quantize_weight,
                        output_transpose=cfg.linear_weight_layout == "KN",
                    )
                    return GroupQuantizeLinear.from_linear(node, cfg)

                if isinstance(node, nn.Embedding) and self.owner.quantize_embedding:
                    cfg = self.owner.embedding
                    weight_name = f"{name}.weight"
                    self.quant_map.param_map[weight_name] = [
                        f"{name}.q_weight",
                        f"{name}.q_scale",
                    ]
                    self.quant_map.map_func[weight_name] = cfg.quantize_weight
                    return GroupQuantizeEmbedding.from_embedding(node, cfg)

                if isinstance(node, MixtralExperts):
                    cfg = self.owner.linear
                    weight_name = f"{name}.weight"
                    self.quant_map.param_map[weight_name] = [
                        f"{name}.q_weight",
                        f"{name}.q_scale",
                    ]
                    self.quant_map.map_func[weight_name] = cfg.quantize_weight
                    return GroupQuantizeMixtralExperts.from_mixtral_experts(node, cfg)

                return self.visit(name, node)

        model.to(dtype=self.model_dtype)
        return _Mutator(self, quant_map).visit(name_prefix, model)


def _embedding_4bit(name: str) -> GroupQuantize:
    return GroupQuantize(
        name=name,
        kind="group-quant",
        group_size=32,
        quantize_dtype="int4",
        storage_dtype="uint32",
        model_dtype="float16",
        linear_weight_layout="NK",
        quantize_embedding=True,
        quantize_final_fc=True,
    )


def _linear_8bit(name: str) -> GroupQuantize:
    return GroupQuantize(
        name=name,
        kind="group-quant",
        group_size=32,
        quantize_dtype="int8",
        storage_dtype="uint32",
        model_dtype="float16",
        linear_weight_layout="NK",
        quantize_embedding=True,
        quantize_final_fc=True,
    )


QUANTIZATION["q4e8f16_1"] = MixedGroupQuantize(
    name="q4e8f16_1",
    linear=_linear_8bit("q4e8f16_1-linear"),
    embedding=_embedding_4bit("q4e8f16_1-embedding"),
)
