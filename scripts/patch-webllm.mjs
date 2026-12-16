// Patch @mlc-ai/web-llm's browser runtime so a compiled sliding-window model
// may ALSO keep a larger total KV-cache capacity (`context_window_size`).
//
// FunctionGemma-270M has 18 layers with a 512-token sliding window (every 6th
// layer is full attention), but the Emporika tool-schema prompt is ~930 tokens.
// Upstream WebLLM rejects context_window_size + sliding_window_size together
// and uses sliding_window_size as the total KV-cache length, which is too short
// for the prompt. The compiled model already has the correct per-layer kernels
// and per-sequence window (TVM patch); this shim only lets the pipeline pass
// maxTotalSeqLen = context_window_size while still enabling sliding attention.
//
// Run automatically via npm postinstall; safe to run repeatedly.
import fs from 'node:fs';

const target = new URL(
  '../node_modules/@mlc-ai/web-llm/lib/index.js',
  import.meta.url
);
const marker = 'Using contextWindowSize as KV-cache capacity';

if (!fs.existsSync(target)) {
  // Dependencies are not installed yet (or this is a production checkout
  // without dev dependencies); nothing to patch.
  process.exit(0);
}

const source = fs.readFileSync(target, 'utf8');
if (source.includes(marker)) {
  console.log('[patch-webllm] @mlc-ai/web-llm sliding-window capacity patch already applied');
  process.exit(0);
}

const beforeWindowCheck = `        if (this.contextWindowSize !== -1 && this.slidingWindowSize !== -1) {
            throw new WindowSizeConfigurationError(this.contextWindowSize, this.slidingWindowSize);
        }
        else if (this.slidingWindowSize != -1) {
            // Use sliding window and attention sink
            log.info("Using slidingWindowSize: ", this.slidingWindowSize);
            if (this.attentionSinkSize >= 0) {
                log.info("Using attentionSinkSize: ", this.attentionSinkSize);
            }
            else {
                throw new AttentionSinkSizeError();
            }
        }
        else if (this.contextWindowSize != -1) {`;

const afterWindowCheck = `        if (this.slidingWindowSize != -1) {
            // Use sliding window and attention sink. A larger context window may
            // be given as the total KV-cache capacity (needed for long prompts
            // such as tool schemas); the sliding window limits attention span.
            log.info("Using slidingWindowSize: ", this.slidingWindowSize);
            if (this.contextWindowSize !== -1) {
                log.info("Using contextWindowSize as KV-cache capacity: ", this.contextWindowSize);
            }
            if (this.attentionSinkSize >= 0) {
                log.info("Using attentionSinkSize: ", this.attentionSinkSize);
            }
            else {
                throw new AttentionSinkSizeError();
            }
        }
        else if (this.contextWindowSize === -1) {
            throw new WindowSizeSpecificationError();
        }
        else if (this.contextWindowSize != -1) {`;

const beforeMaxLen = `        const maxTotalSeqLen = this.slidingWindowSize != -1
            ? this.slidingWindowSize
            : this.contextWindowSize;`;
const afterMaxLen = `        const maxTotalSeqLen = this.contextWindowSize != -1
            ? this.contextWindowSize
            : this.slidingWindowSize;`;

if (!source.includes(beforeWindowCheck) || !source.includes(beforeMaxLen)) {
  console.warn(
    '[patch-webllm] @mlc-ai/web-llm layout did not match the expected 0.2.84 build; ' +
      'skipping patch. Check the installed version if sliding-window inference fails.'
  );
  process.exit(0);
}

const patched = source
  .replace(beforeWindowCheck, afterWindowCheck)
  .replace(beforeMaxLen, afterMaxLen);
fs.writeFileSync(target, patched);
console.log('[patch-webllm] patched @mlc-ai/web-llm for mixed sliding-window + context capacity');
