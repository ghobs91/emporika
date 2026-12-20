import { describe, expect, it } from 'vitest';
import { localAIError } from '@/lib/webllm/status';

describe('local AI failure messages', () => {
  it('explains why WebGPU cannot run the model and states the fallback', () => {
    const error = localAIError('webgpu');
    expect(error.code).toBe('webgpu');
    expect(error.message).toMatch(/WebGPU is not available/i);
    expect(error.message).toMatch(/deterministic planner/i);
  });

  it('gives an actionable download message and preserves the code', () => {
    const error = localAIError('download-needed');
    expect(error.code).toBe('download-needed');
    expect(error.message).toMatch(/not been downloaded/i);
    expect(error.message).toMatch(/Enable on-device AI/i);
    expect(error.message).toMatch(/deterministic planner/i);
  });

  it('does not claim a fallback for an aborted request', () => {
    const error = localAIError('aborted');
    expect(error.code).toBe('aborted');
    expect(error.message).not.toMatch(/deterministic planner/i);
  });

  it('keeps the technical detail for load, timeout and parse failures', () => {
    expect(localAIError('init-failed', 'worker crashed').message).toContain('worker crashed');
    expect(localAIError('timeout').message).toMatch(/30 second timeout/i);
    expect(localAIError('invalid-output', 'finish reason: length').message).toContain(
      'finish reason: length'
    );
    expect(localAIError('parse-failed', 'kernel error').message).toContain('kernel error');
  });

  it('covers policy blocks (data saver, memory, disabled)', () => {
    expect(localAIError('data-saver').message).toMatch(/Data Saver/i);
    expect(localAIError('memory').message).toMatch(/enough memory/i);
    expect(localAIError('disabled').message).toMatch(/disabled by configuration/i);
  });
});
