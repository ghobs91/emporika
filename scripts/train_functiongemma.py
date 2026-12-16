#!/usr/bin/env python3
"""Fine-tune FunctionGemma-270M with Unsloth Studio's MLX backend.

The Unsloth `train` CLI does not expose `--lr-scheduler-type`, so this driver
reuses the same Studio MLX trainer adapter with the exact settings requested
for Emporika (16-bit LoRA, cosine LR, completion-only loss, effective batch 8).

Run with the Unsloth Studio Python:
  ~/.unsloth/studio/unsloth_studio/bin/python scripts/train_functiongemma.py

Micro-batch of 4 x accum 2 = effective batch 8: batch 8 in one forward pass
allocates > the MLX Metal memory guard for the 262k vocab logits and stalls.
"""
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)

from unsloth_cli.commands.train import (  # noqa: E402
    _create_cli_trainer,
    _dataset_modalities,
    _optimizer_for_host,
)
from unsloth_cli.config import Config  # noqa: E402

MODEL = "unsloth/functiongemma-270m-it"
OUTPUT_DIR = os.environ.get("FUNCTIONGEMMA_OUTPUT_DIR", "./artifacts/training-v4")
SETTINGS = dict(
    max_seq_length=1280,
    load_in_4bit=False,  # 16-bit LoRA; 4-bit QLoRA loses schema accuracy at 270M
    output_dir=OUTPUT_DIR,
    num_epochs=3,
    learning_rate=1e-4,
    lr_scheduler_type="cosine",
    batch_size=4,
    gradient_accumulation_steps=2,  # effective batch size 8
    warmup_steps=30,
    max_steps=0,
    save_steps=300,
    save_total_limit=0,
    weight_decay=0.0,
    random_seed=3407,
    packing=False,
    train_on_completions=True,
)


def main() -> int:
    cfg = Config(model=MODEL)
    cfg.training.max_seq_length = SETTINGS["max_seq_length"]
    cfg.training.load_in_4bit = False
    cfg.training.output_dir = Path(SETTINGS["output_dir"])
    cfg.training.num_epochs = SETTINGS["num_epochs"]
    cfg.training.learning_rate = SETTINGS["learning_rate"]
    cfg.training.batch_size = SETTINGS["batch_size"]
    cfg.training.gradient_accumulation_steps = SETTINGS["gradient_accumulation_steps"]
    cfg.training.warmup_steps = SETTINGS["warmup_steps"]
    cfg.training.save_steps = SETTINGS["save_steps"]
    cfg.training.weight_decay = SETTINGS["weight_decay"]
    cfg.training.random_seed = SETTINGS["random_seed"]
    cfg.training.packing = SETTINGS["packing"]
    cfg.training.train_on_completions = SETTINGS["train_on_completions"]
    cfg.training.gradient_checkpointing = "none"
    cfg.lora.lora_r = 16
    cfg.lora.lora_alpha = 32
    cfg.lora.lora_dropout = 0.0
    cfg.lora.target_modules = "q_proj,k_proj,v_proj,o_proj,gate_proj,up_proj,down_proj"

    trainer = _create_cli_trainer(cfg.model, None)
    is_dataset_image, is_dataset_audio = _dataset_modalities(cfg, None, False)
    if not trainer.load_model(
        model_name=cfg.model,
        max_seq_length=cfg.training.max_seq_length,
        load_in_4bit=False,
        full_finetuning=False,
        hf_token=None,
        is_dataset_image=is_dataset_image,
        is_dataset_audio=is_dataset_audio,
        trust_remote_code=False,
        use_gradient_checkpointing="none",
    ):
        print("Model load failed", file=sys.stderr)
        return 1
    if not trainer.prepare_model_for_training(
        use_lora=True,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        lora_r=16,
        lora_alpha=32,
        lora_dropout=0.0,
        use_gradient_checkpointing="none",
        random_state=3407,
    ):
        print("Model preparation failed", file=sys.stderr)
        return 1
    result = trainer.load_and_format_dataset(
        dataset_source="",
        format_type="auto",
        local_datasets=["data/train.jsonl"],
        hf_token=None,
    )
    if result is None:
        print("Dataset load failed", file=sys.stderr)
        return 1
    ds, eval_ds = result
    kwargs = dict(
        output_dir=str(ROOT / SETTINGS["output_dir"]),
        num_epochs=SETTINGS["num_epochs"],
        learning_rate=SETTINGS["learning_rate"],
        lr_scheduler_type=SETTINGS["lr_scheduler_type"],
        batch_size=SETTINGS["batch_size"],
        gradient_accumulation_steps=SETTINGS["gradient_accumulation_steps"],
        warmup_steps=SETTINGS["warmup_steps"],
        max_steps=0,
        save_steps=SETTINGS["save_steps"],
        save_total_limit=0,
        weight_decay=SETTINGS["weight_decay"],
        random_seed=SETTINGS["random_seed"],
        packing=False,
        train_on_completions=True,
        max_seq_length=SETTINGS["max_seq_length"],
        enable_wandb=False,
        enable_tensorboard=False,
        optim=_optimizer_for_host("adamw_8bit"),
    )
    if not trainer.start_training(dataset=ds, eval_dataset=eval_ds, **kwargs):
        print("Training failed to start", file=sys.stderr)
        return 1
    last_step = -1
    try:
        while trainer.training_thread and trainer.training_thread.is_alive():
            p = trainer.get_training_progress()
            if getattr(p, "error", None):
                print(f"ERROR: {p.error}", flush=True)
                break
            step = getattr(p, "step", 0)
            if step != last_step:
                last_step = step
                print(
                    f"[progress] step={step} epoch={getattr(p, 'epoch', 0)} "
                    f"loss={(getattr(p, 'loss', 0) or 0):.4f} "
                    f"status={getattr(p, 'status_message', '')}",
                    flush=True,
                )
            time.sleep(1)
    except KeyboardInterrupt:
        trainer.stop_training()
    finally:
        if trainer.training_thread:
            trainer.training_thread.join()
    final = trainer.get_training_progress()
    if getattr(final, "error", None):
        print(f"Training error: {final.error}", file=sys.stderr)
        return 1
    print(
        f"DONE step={getattr(final, 'step', 0)} completed={getattr(final, 'is_completed', False)}",
        flush=True,
    )
    return 0 if getattr(final, "is_completed", False) else 1


if __name__ == "__main__":
    raise SystemExit(main())
