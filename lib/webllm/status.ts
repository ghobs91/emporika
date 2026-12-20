// ── Local AI availability messages ─────────────────────────────────────
//
// Every path that gives up on the on-device planner must say *why*. The
// deterministic planner is still allowed to answer the search, but a shopper
// (and a developer reading the panel) should never be left guessing whether
// the model ran, was still loading, or failed.

import type { LocalAIReason } from './capability';

export type LocalAIErrorCode =
  | LocalAIReason
  | 'disabled'
  | 'init-failed'
  | 'not-ready'
  | 'timeout'
  | 'invalid-output'
  | 'parse-failed'
  | 'aborted'
  | 'unknown';

export interface LocalAIError {
  code: LocalAIErrorCode;
  /** Human-readable explanation, shown in the UI and used in telemetry. */
  message: string;
  /** Raw technical detail, when one was reported by the engine/worker. */
  detail?: string;
}

const FALLBACK_SUFFIX = 'This search used the deterministic planner instead.';

function cleanDetail(detail?: string): string {
  const trimmed = detail?.trim();
  return trimmed ? trimmed : '';
}

/** Build a structured local-AI failure with a clear, actionable message. */
export function localAIError(code: LocalAIErrorCode, detail?: string): LocalAIError {
  const raw = cleanDetail(detail);
  let message: string;

  switch (code) {
    case 'disabled':
      message = `On-device AI is disabled by configuration (NEXT_PUBLIC_WEBLLM_ENABLED=false). ${FALLBACK_SUFFIX}`;
      break;
    case 'webgpu':
      message = `WebGPU is not available in this browser, so the on-device AI model cannot run. ${FALLBACK_SUFFIX}`;
      break;
    case 'memory':
      message = `This device does not have enough memory for the on-device AI model. ${FALLBACK_SUFFIX}`;
      break;
    case 'data-saver':
      message = `Data Saver is on, so the on-device AI model was not downloaded. ${FALLBACK_SUFFIX}`;
      break;
    case 'download-needed':
      message = `The on-device AI model has not been downloaded yet. Click “Enable on-device AI” to download it. ${FALLBACK_SUFFIX}`;
      break;
    case 'init-failed':
      message = `The on-device AI model failed to load${raw ? `: ${raw}` : ''}. ${FALLBACK_SUFFIX}`;
      break;
    case 'not-ready':
      message = `The on-device AI model is not ready${raw ? `: ${raw}` : ''}. ${FALLBACK_SUFFIX}`;
      break;
    case 'timeout':
      message = `The on-device AI model took too long to interpret this query (30 second timeout). ${FALLBACK_SUFFIX}`;
      break;
    case 'invalid-output':
      message = `The on-device AI model returned a response that could not be parsed as a search plan${raw ? ` (${raw})` : ''}. ${FALLBACK_SUFFIX}`;
      break;
    case 'parse-failed':
      message = `The on-device AI model failed while interpreting this query${raw ? `: ${raw}` : ''}. ${FALLBACK_SUFFIX}`;
      break;
    case 'aborted':
      message = 'The on-device AI request was cancelled.';
      break;
    case 'unknown':
    default:
      message = `The on-device AI model could not be used${raw ? `: ${raw}` : ''}. ${FALLBACK_SUFFIX}`;
      break;
  }

  return {
    code,
    message,
    ...(raw ? { detail: raw } : {}),
  };
}

/** Extract a clear failure message from any thrown/worker error detail. */
export function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
