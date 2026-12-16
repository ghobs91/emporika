import { describe, expect, it } from 'vitest';
import {
  FUNCTIONGEMMA_MODEL_ID,
  parseFunctionGemmaOutput,
  searchProductsArgsSchema,
  toolCallToPreferences,
  toolCallToProductFilters,
  toolCallToSearchPlan,
  toolCallToSearchRequest,
} from '@/lib/webllm/functiongemma';
import { buildFunctionGemmaPrompt } from '@/lib/webllm/functiongemma-prompt';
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
    expect(plan.sourceStrategy.preferredProviders).toEqual(['walmart', 'ebay']);
    expect(plan.sourceStrategy.searchMode).toBe('preferred_only');

    const prefs = toolCallToPreferences(args);
    expect(prefs.budget).toEqual({ max: 140 });
    expect(prefs.maxResults).toBe(5);
    // Model hints like required_features/free_shipping must not turn missing
    // payload data into a strict zero-result gate.
    expect(prefs.strictness).toBeUndefined();
    expect(prefs.providerCoverage).toBe(0);
    expect(prefs.includedProviders).toEqual(['walmart', 'ebay']);
    expect(prefs.taste).toBeUndefined();

    const filters = toolCallToProductFilters(args);
    expect(filters).toMatchObject({ maxPrice: 140 });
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
    expect(request.candidatePlan).toEqual(plan);
    expect(request.sort).toBe('price-asc');
    expect(request.query).toBe("men's trail running shoes");
  });

  it('keeps model id stable', () => {
    expect(FUNCTIONGEMMA_MODEL_ID).toBe('emporika-functiongemma-270m-q8f16_1-MLC');
  });
});
