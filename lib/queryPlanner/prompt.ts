// ── FunctionGemma shopping planner prompt ───────────────────────────────
//
// Mirrors the exact FunctionGemma chat template produced by
// `tokenizer.apply_chat_template(..., tools=[...])`: a developer turn with
// `<start_function_declaration>` / `<start_function_call>` control tokens,
// followed by the user turn and an open model turn for generation.

import {
  PLAN_SHOPPING_SEARCH_DECLARATION,
  PLAN_SHOPPING_SEARCH_FUNCTION,
} from './types';

const STRING_ESCAPE = '<escape>';

function escapeValue(value: string): string {
  // `<escape>` is FunctionGemma's string delimiter. Keep it out of literal
  // values just in case a model/user query contains the control token.
  return `${STRING_ESCAPE}${value.replaceAll(STRING_ESCAPE, '')}${STRING_ESCAPE}`;
}

function serializeDeclarationValue(value: unknown): string {
  if (typeof value === 'string') return escapeValue(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map(serializeDeclarationValue).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${key}:${serializeDeclarationValue(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return 'null';
}

/** The `declaration:plan_shopping_search{...}` body (no surrounding tokens). */
export function functionGemmaDeclaration(): string {
  return `declaration:${PLAN_SHOPPING_SEARCH_FUNCTION}${serializeDeclarationValue(
    PLAN_SHOPPING_SEARCH_DECLARATION
  )}`;
}

export const FUNCTIONGEMMA_SHOPPING_PROMPT_PREFIX =
  `<bos><start_of_turn>developer\n` +
  'You are a model that can do function calling with the following functions' +
  `<start_function_declaration>${functionGemmaDeclaration()}<end_function_declaration>` +
  '<end_of_turn>\n<start_of_turn>user\n';

export const FUNCTIONGEMMA_SHOPPING_PROMPT_SUFFIX =
  '<end_of_turn>\n<start_of_turn>model\n';

/** Build the exact FunctionGemma prompt for one shopper query. */
export function buildShoppingPlanPrompt(query: string): string {
  return `${FUNCTIONGEMMA_SHOPPING_PROMPT_PREFIX}${query.trim()}${FUNCTIONGEMMA_SHOPPING_PROMPT_SUFFIX}`;
}

/** Alias kept next to the older FunctionGemma prompt helper. */
export const buildFunctionGemmaShoppingPrompt = buildShoppingPlanPrompt;
