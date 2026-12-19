// ── Qwen3 prompt & tool schema for local query planning ───────────────
//
// The browser worker runs `onnx-community/Qwen3-0.6B-ONNX` through
// Transformers.js with the model's own chat template. Unlike the old
// FunctionGemma template prefix, the chat template is applied inside the
// pipeline, so this module only owns the static system instruction and the
// exact tool definitions passed to the template.

import tools from '@/data/tools.json';

/**
 * Tool definitions shared with the local model's chat template.
 *
 * Store and condition filters are omitted from the schema on purpose: the
 * model cannot see the shopper's current selection and previously inferred
 * "new" from "New Balance" or picked a store by itself. Those controls stay
 * in the shopper's own sidebar pills.
 */
const HIDDEN_SEARCH_ARGS = new Set(['retailers', 'condition']);

export const QWEN_TOOLS = tools.map((tool) => {
  if (tool.function.name !== 'search_products') return tool;
  const parameters = tool.function.parameters;
  return {
    ...tool,
    function: {
      ...tool.function,
      parameters: {
        ...parameters,
        properties: Object.fromEntries(
          Object.entries(parameters.properties).filter(
            ([key]) => !HIDDEN_SEARCH_ARGS.has(key)
          )
        ),
      },
    },
  };
});

/** System instruction for the local search planner. */
export const QWEN_SYSTEM_PROMPT =
  "You are Emporika's search query planner. Convert the shopper's natural-language request into a single call to search_products. " +
  'Extract every constraint the shopper explicitly states into its own argument, and never invent constraints they did not state. ' +
  'The query argument is the product search phrase: remove price limits, sort wording, and store names from it, but KEEP brand names, product-line names, features, colors and sizes in the query as well as in their structured arguments, so retailers return matching listings and their facets exist. ' +
  'Put brand names and brand/product-line qualifiers in brands (for example "Nespresso" and "Vertuo"), and put feature or attribute qualifiers in required_features (for example "decaf" or "waterproof"). ' +
  'Do not confuse a branding word with a condition: "New Balance" is a brand, not condition "new". ' +
  'Never set retailers or condition; the shopper chooses stores and product condition with their own filters. ' +
  'Set max_price or min_price for stated price limits, color for a stated color, size for a stated size, ' +
  'exclude_brands for avoided brands, exclusions for must-not-have attributes, sort for a stated ordering, and limit for a stated result count. ' +
  'Omit arguments the shopper did not state. Only call list_retailers when the shopper asks which stores are searched. ' +
  'Always emit exactly one function call and no prose.\n' +
  'Examples:\n' +
  'User: black shoes under $80\n' +
  'Call: {"name":"search_products","arguments":{"query":"black shoes","color":"black","max_price":80,"currency":"USD"}}\n' +
  'User: nespresso vertuo decaf\n' +
  'Call: {"name":"search_products","arguments":{"query":"nespresso vertuo decaf","brands":["Nespresso","Vertuo"],"required_features":["decaf"]}}\n' +
  'User: New Balance 327 sneakers\n' +
  'Call: {"name":"search_products","arguments":{"query":"New Balance 327 sneakers","brands":["New Balance"]}}\n' +
  'User: robot vacuum with roller mop\n' +
  'Call: {"name":"search_products","arguments":{"query":"robot vacuum with roller mop","required_features":["roller mop"]}}\n' +
  'User: waterproof trail running shoes size 10 under $140\n' +
  'Call: {"name":"search_products","arguments":{"query":"waterproof trail running shoes","required_features":["waterproof"],"size":"10","max_price":140}}\n' +
  'User: cheapest 4k usb-c monitor with free shipping\n' +
  'Call: {"name":"search_products","arguments":{"query":"4k usb-c monitor","sort":"price_low_to_high","free_shipping":true}}';

export interface QwenChatMessage {
  role: 'system' | 'user';
  content: string;
}

/** Chat messages passed to the Transformers.js text-generation pipeline. */
export function buildQwenMessages(query: string): QwenChatMessage[] {
  return [
    { role: 'system', content: QWEN_SYSTEM_PROMPT },
    { role: 'user', content: query.trim() },
  ];
}
