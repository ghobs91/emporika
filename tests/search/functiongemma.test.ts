import { describe, expect, it } from 'vitest';
import {
  FUNCTIONGEMMA_MODEL_ID,
  parseFunctionGemmaOutput,
  searchProductsArgsSchema,
  sanitizeSearchArgsForUi,
  toolCallToPreferences,
  toolCallToProductFilters,
  toolCallToSearchPlan,
  toolCallToSearchRequest,
} from '@/lib/webllm/functiongemma';
import { buildFunctionGemmaPrompt } from '@/lib/webllm/functiongemma-prompt';
import { QWEN_SYSTEM_PROMPT, QWEN_TOOLS } from '@/lib/webllm/qwen-prompt';
import {
  buildQueryPlannerAppConfig,
  FUNCTIONGEMMA_MODEL_HOSTED_PATH,
  FUNCTIONGEMMA_MODEL_PATH,
} from '@/lib/queryPlanner/model';
import { searchRequestSchema, validatePlan } from '@/search/schemas';

describe('FunctionGemma tool parser', () => {
  it('parses the native FunctionGemma function-call syntax', () => {
    const raw =
      '<start_function_call>call:search_products{exclusions:[<escape>leather<escape>],max_price:140,query:<escape>trail running shoes<escape>,required_features:[<escape>waterproof<escape>],retailers:[<escape>walmart<escape>,<escape>ebay<escape>],size:<escape>10<escape>,sort:<escape>price_low_to_high<escape>}>';
    const call = parseFunctionGemmaOutput(raw);
    expect(call).toEqual({
      tool: 'search_products',
      arguments: {
        query: 'trail running shoes',
        max_price: 140,
        required_features: ['waterproof'],
        exclusions: ['leather'],
        retailers: ['walmart', 'ebay'],
        size: '10',
        sort: 'price_low_to_high',
      },
    });
  });

  it('parses OpenAI-style JSON tool calls as a fallback', () => {
    const raw = JSON.stringify({
      tool_calls: [
        {
          function: {
            name: 'search_products',
            arguments: JSON.stringify({ query: '4k monitor', max_price: 300 }),
          },
        },
      ],
    });
    expect(parseFunctionGemmaOutput(raw)).toEqual({
      tool: 'search_products',
      arguments: { query: '4k monitor', max_price: 300 },
    });
  });

  it('returns null for malformed or schema-invalid calls', () => {
    expect(parseFunctionGemmaOutput('no call here')).toBeNull();
    expect(
      parseFunctionGemmaOutput(
        '<start_function_call>call:search_products{condition:<escape>broken<escape>,query:<escape>tv<escape>}<end_function_call>'
      )
    ).toBeNull();
    expect(
      parseFunctionGemmaOutput(
        '<start_function_call>call:search_products{max_price:10,min_price:50,query:<escape>tv<escape>}<end_function_call>'
      )
    ).toBeNull();
    expect(
      parseFunctionGemmaOutput(
        '<start_function_call>call:unknown_tool{query:<escape>tv<escape>}<end_function_call>'
      )
    ).toBeNull();
  });

  it('parses list_retailers', () => {
    expect(
      parseFunctionGemmaOutput(
        '<start_function_call>call:list_retailers{}<end_function_call>'
      )
    ).toEqual({ tool: 'list_retailers', arguments: {} });
  });

  it('rejects overlapping preferred and excluded brands', () => {
    const result = searchProductsArgsSchema.safeParse({
      query: 'laptop',
      brands: ['Apple'],
      exclude_brands: ['apple'],
    });
    expect(result.success).toBe(false);
  });

  it('renders a prompt containing declarations, query and generation header', () => {
    const prompt = buildFunctionGemmaPrompt('black shoes under $50');
    expect(prompt.startsWith('<bos>')).toBe(true);
    expect(prompt).toContain(
      'You are a model that can do function calling with the following functions'
    );
    expect(prompt).toContain('<start_function_declaration>declaration:search_products');
    expect(prompt).toContain('declaration:list_retailers');
    expect(prompt).toContain('<start_of_turn>user\nblack shoes under $50<end_of_turn>');
    expect(prompt.endsWith('<start_of_turn>model\n')).toBe(true);
  });

  it('maps parsed arguments onto a valid SearchPlan and SearchRequest', () => {
    const args = searchProductsArgsSchema.parse({
      query: "men's trail running shoes",
      max_price: 140,
      required_features: ['waterproof', 'black', '10'],
      exclusions: ['leather'],
      color: 'black',
      size: '10',
      condition: 'used',
      retailers: ['walmart', 'ebay'],
      sort: 'price_low_to_high',
      limit: 5,
      free_shipping: true,
      min_rating: 4,
      country: 'US',
    });
    const plan = toolCallToSearchPlan(args);
    expect(validatePlan(plan).valid).toBe(true);
    expect(plan.searches[0].query).toBe("men's trail running shoes");
    expect(plan.hardFilters.maxPrice).toBe(140);
    expect(plan.hardFilters.requiredFeatures).toEqual(
      expect.arrayContaining(['waterproof', 'black', '10'])
    );
    expect(plan.hardFilters.exclusions).toContain('leather');
    // Retailer and condition filters belong to the shopper's own controls,
    // never to an inferred model argument.
    expect(plan.hardFilters.allowedConditions).toBeUndefined();
    expect(plan.sourceStrategy.preferredProviders).toBeUndefined();
    expect(plan.sourceStrategy.searchMode).toBe('all_eligible');

    const prefs = toolCallToPreferences(args);
    expect(prefs.budget).toEqual({ max: 140 });
    expect(prefs.maxResults).toBe(5);
    // Model hints like required_features/free_shipping must not turn missing
    // payload data into a strict zero-result gate.
    expect(prefs.strictness).toBeUndefined();
    expect(prefs.providerCoverage).toBe(0);
    expect(prefs.includedProviders).toBeUndefined();
    expect(prefs.allowedConditions).toBeUndefined();
    expect(prefs.taste).toBeUndefined();

    const filters = toolCallToProductFilters(args);
    expect(filters).toMatchObject({ maxPrice: 140 });
    expect(filters.conditions).toBeUndefined();
    // Model feature hints are free text for the server plan/ranker, not exact
    // payload-mined feature tags. Copying them into URL features ("robot
    // vacuum", "roller mop") empties the client grid.
    expect(filters.features).toBeUndefined();
    // Rating/shipping are frequently absent from normalized offers; mapping
    // them into exact client filters would empty an otherwise populated grid.
    expect(filters.minRating).toBeUndefined();
    expect(filters.freeShipping).toBeUndefined();

    const request = toolCallToSearchRequest(args, {
      destination: { country: 'US' },
      sort: 'relevance',
    });
    expect(searchRequestSchema.safeParse(request).success).toBe(true);
    expect(request.candidatePlan?.hardFilters.requiredFeatures).toBeUndefined();
    expect(request.preferences?.priorities).toEqual(
      expect.arrayContaining(['waterproof', 'black', '10'])
    );
    expect(request.sort).toBe('price-asc');
    expect(request.query).toBe("men's trail running shoes");
    expect(request.preferences?.includedProviders).toBeUndefined();
    expect(request.preferences?.allowedConditions).toBeUndefined();

    const rawRequest = toolCallToSearchRequest(args, {
      originalQuery: 'waterproof trail shoes size 10 under $140',
    });
    expect(rawRequest.query).toBe('waterproof trail shoes size 10 under $140');
    expect(rawRequest.candidatePlan?.searches[0].query).toBe(
      'waterproof trail shoes size 10 under $140'
    );
    expect(rawRequest.candidatePlan?.hardFilters.requiredFeatures).toBeUndefined();

    expect(sanitizeSearchArgsForUi(args)).not.toHaveProperty('retailers');
    expect(sanitizeSearchArgsForUi(args)).not.toHaveProperty('condition');
    expect(sanitizeSearchArgsForUi(args).query).toBe("men's trail running shoes");
  });

  it('does not offer retailer or condition arguments to the Qwen planner', () => {
    const searchTool = QWEN_TOOLS.find(
      (tool) => tool.type === 'function' && tool.function.name === 'search_products'
    );
    expect(searchTool).toBeDefined();
    const properties = searchTool?.type === 'function'
      ? searchTool.function.parameters.properties
      : {};
    expect(properties).not.toHaveProperty('retailers');
    expect(properties).not.toHaveProperty('condition');
    expect(QWEN_SYSTEM_PROMPT).toContain('Never set retailers or condition');
  });

  it('keeps model id stable', () => {
    expect(FUNCTIONGEMMA_MODEL_ID).toBe('functiongemma-270m-shopping-q4e8f16_1-MLC');
  });

  it('loads the compiled model from GitHub Pages without prefixing the origin', () => {
    expect(FUNCTIONGEMMA_MODEL_PATH).toBe(FUNCTIONGEMMA_MODEL_HOSTED_PATH);
    expect(FUNCTIONGEMMA_MODEL_PATH).toContain(`/resolve/main/${FUNCTIONGEMMA_MODEL_ID}`);
    const record = buildQueryPlannerAppConfig('https://emporika.example').model_list[0];
    expect(record.model).toBe(FUNCTIONGEMMA_MODEL_PATH);
    expect(record.model_lib).toBe(
      `${FUNCTIONGEMMA_MODEL_PATH}/functiongemma-270m-shopping-q4e8f16_1-webgpu.wasm`
    );
  });

});

describe('UI-selected sort disables provider coverage', () => {
  it('toolCallToSearchRequest uses the dropdown sort as an explicit ordering', () => {
    const call = parseFunctionGemmaOutput(
      '<start_function_call>call:search_products{query:<escape>robot vacuum<escape>}<end_function_call>'
    );
    expect(call?.tool).toBe('search_products');
    if (!call || call.tool !== 'search_products') return;
    const request = toolCallToSearchRequest(call.arguments, { sort: 'price-asc' });
    expect(request.sort).toBe('price-asc');
    expect(request.preferences?.providerCoverage).toBe(0);
  });
});
