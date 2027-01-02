'use client';

import { UnifiedProduct, type VariantAvailability, type UnifiedVariant } from '@/types/unified';
import { X, Star, Truck, Zap, Package, ExternalLink, ShoppingCart, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useState } from 'react';
import { useCart } from '@/context/CartContext';
import { useMerchantCheckout } from '@/hooks/useMerchantCheckout';
import { recordInteraction } from '@/lib/learning';
import { getRetailerInfo } from '@/lib/retailer';
import MerchantLogo from '@/components/MerchantLogo';
import BookmarkButton from '@/components/BookmarkButton';
import {
  axisOfOptionName,
  colorSwatchBackground,
  isLightSwatch,
  normalizeAxisValue,
  sortSizeValues,
} from '@/lib/variant-options';

interface CartResult {
  success: boolean;
  action?: 'proceed' | 'buyer_input_required' | 'retry_or_fallback';
  idempotencyKey?: string;
  requestConstraints?: unknown;
  cart?: {
    id: string;
    lineItems: Array<{
      title?: string;
      price?: number;
      quantity: number;
      totals?: Array<{ type: string; amount: number; label: string }>;
    }>;
    totals: Array<{ type: string; amount: number; label: string }>;
    currency?: string;
    continueUrl: string;
    expiresAt?: string;
  };
  errors?: Array<{ code: string; content: string; severity?: string }>;
  warnings?: Array<{ code: string; content: string }>;
  error?: string;
}

interface ProductModalProps {
  product: UnifiedProduct;
  isOpen: boolean;
  onClose: () => void;
}

export default function ProductModal({ product, isOpen, onClose }: ProductModalProps) {
  const [cartState, setCartState] = useState<'idle' | 'creating' | 'created' | 'error'>('idle');
  const [cartResult, setCartResult] = useState<CartResult | null>(null);
  const [selectedColor, setSelectedColor] = useState<string | undefined>(undefined);
  const [selectedSize, setSelectedSize] = useState<string | undefined>(undefined);
  const { addItem, setIsOpen: setCartOpen } = useCart();
  const { startCheckout } = useMerchantCheckout();

  // A new product (or reopening the same one) starts at the offer's own
  // default variant instead of keeping the previous product's selection.
  useEffect(() => {
    setSelectedColor(undefined);
    setSelectedSize(undefined);
    setCartState('idle');
    setCartResult(null);
  }, [product.id, product.variantId, isOpen]);
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
    }

    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen, onClose]);

  // Deterministic learning: opening a product is a weak "click" signal.
  useEffect(() => {
    if (isOpen) {
      recordInteraction({ kind: 'click', brand: product.brand });
    }
  }, [isOpen, product.id, product.brand]);

  if (!isOpen) return null;

  const formatPrice = (price: number | undefined) => {
    if (typeof price !== 'number' || !Number.isFinite(price)) return '—';
    return `$${price.toFixed(2)}`;
  };

  const decodeHtmlEntities = (text: string) => {
    const textarea = document.createElement('textarea');
    textarea.innerHTML = text;
    return textarea.value;
  };

  const formatDescription = (description: string): string => {
    if (!description) return '';
    // Descriptions arrive already plain-text from `search/attributes.ts`; this
    // strips markup defensively for any producer that sends raw HTML, so the
    // modal never shows `<b>` or `&amp;`.
    return decodeHtmlEntities(
      description
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/[ \t]+/g, ' ')
      .trim();
  };

  // Properties mined from the retailer's description (see
  // `search/attributes.ts`) are the structured view; the description below
  // stays the retailer's own prose. The old regex guessed specs out of prose
  // and rarely found more than three, which is why this grid was almost never
  // shown.
  const specifications = product.specifications ?? [];
  // The description's feature tags, deduped and capped by `search/attributes`.
  const featureTags = (product.features ?? []).slice(0, 8);
  const descriptionText = product.shortDescription
    ? formatDescription(product.shortDescription)
    : undefined;

  // Variant matrix: colour and size options come from the variants the
  // retailer reported (Shopify options, eBay variation aspects). A selection
  // resolves the concrete variant so price, image, stock and checkout follow
  // the shopper's choice.
  const variants: UnifiedVariant[] = product.variants ?? [];
  const collectOptionValues = (axis: 'color' | 'size'): string[] => {
    const seen = new Map<string, string>();
    for (const variant of variants) {
      for (const option of variant.selectedOptions) {
        if (axisOfOptionName(option.name) !== axis) continue;
        const key = normalizeAxisValue(option.value);
        if (key && !seen.has(key)) seen.set(key, option.value.trim());
      }
    }
    return [...seen.values()];
  };
  const colorValues = collectOptionValues('color');
  const sizeValues = sortSizeValues(collectOptionValues('size'));
  const variantMatchesOption = (variant: UnifiedVariant, axis: 'color' | 'size', value: string) =>
    variant.selectedOptions.some(
      (option) =>
        axisOfOptionName(option.name) === axis &&
        normalizeAxisValue(option.value) === normalizeAxisValue(value)
    );
  const hasVariantSelection = Boolean(selectedColor || selectedSize);
  const selectedVariant = hasVariantSelection
    ? variants.find(
        (variant) =>
          (!selectedColor || variantMatchesOption(variant, 'color', selectedColor)) &&
          (!selectedSize || variantMatchesOption(variant, 'size', selectedSize))
      )
    : undefined;
  const selectionUnavailable = hasVariantSelection && !selectedVariant;

  const availabilityLabel = (availability: VariantAvailability): string => {
    switch (availability) {
      case 'in_stock':
        return 'In Stock';
      case 'limited':
        return 'Limited stock';
      case 'out_of_stock':
        return 'Out of Stock';
      default:
        return 'Stock not reported';
    }
  };
  const availabilityTone = (availability: VariantAvailability): string => {
    switch (availability) {
      case 'in_stock':
        return 'text-green-600 dark:text-green-400';
      case 'limited':
        return 'text-amber-600 dark:text-amber-400';
      case 'out_of_stock':
        return 'text-red-600 dark:text-red-400';
      default:
        return 'text-gray-500 dark:text-gray-400';
    }
  };
  /** Stock status of one option value given the other axis's selection. */
  const optionStatus = (axis: 'color' | 'size', value: string): VariantAvailability | 'none' => {
    const otherSelection = axis === 'color' ? selectedSize : selectedColor;
    const otherAxis = axis === 'color' ? 'size' : 'color';
    const candidates = variants.filter(
      (variant) =>
        variantMatchesOption(variant, axis, value) &&
        (!otherSelection || variantMatchesOption(variant, otherAxis, otherSelection))
    );
    if (candidates.length === 0) return 'none';
    if (candidates.some((variant) => variant.availability === 'in_stock')) return 'in_stock';
    if (candidates.some((variant) => variant.availability === 'limited')) return 'limited';
    if (candidates.some((variant) => variant.availability === 'unknown')) return 'unknown';
    return 'out_of_stock';
  };
  const optionStatusLabel = (status: VariantAvailability | 'none'): string =>
    status === 'none' ? 'Not available' : availabilityLabel(status);

  // If the selected variant changes the variantId, drop any cart created for
  // the previous variation so "Added to cart" can't describe a different buy.
  const handleSelectColor = (value: string) => {
    const next = normalizeAxisValue(selectedColor ?? '') === normalizeAxisValue(value) ? undefined : value;
    setSelectedColor(next);
    setCartResult(null);
    setCartState('idle');
  };
  const handleSelectSize = (value: string) => {
    const next = normalizeAxisValue(selectedSize ?? '') === normalizeAxisValue(value) ? undefined : value;
    setSelectedSize(next);
    setCartResult(null);
    setCartState('idle');
  };

  const displayPrice = selectedVariant ? (selectedVariant.price ?? product.price) : product.price;
  const displayOriginalPrice = selectedVariant
    ? (selectedVariant.originalPrice ?? (selectedVariant.price === undefined ? product.originalPrice : undefined))
    : product.originalPrice;
  const displayImage = selectedVariant?.image ?? product.image;
  const displayAvailability: VariantAvailability | undefined = selectedVariant
    ? selectedVariant.availability
    : selectionUnavailable
      ? 'out_of_stock'
      : product.availableOnline === undefined
        ? undefined
        : product.availableOnline
          ? 'in_stock'
          : 'out_of_stock';
  const canPurchase =
    !selectionUnavailable && (selectedVariant ? selectedVariant.availability !== 'out_of_stock' : product.availableOnline !== false);
  const selectedOptionSummary = [selectedColor, selectedSize].filter(Boolean).join(' / ');

  const discount = displayOriginalPrice && typeof displayPrice === 'number' && displayOriginalPrice > displayPrice
    ? Math.round(((displayOriginalPrice - displayPrice) / displayOriginalPrice) * 100)
    : 0;

  // Label and favicon come from the shared retailer registry so a new
  // provider cannot silently fall through to a lowercase slug + no icon.
  const { label: sourceLabel, favicon: sourceFavicon } = getRetailerInfo(product.source);

  const getSourceColor = () => {
    switch (product.source) {
      case 'walmart': return 'bg-blue-600';
      case 'target': return 'target-logo-bg';
      case 'bestbuy': return 'bg-yellow-500';
      case 'ebay': return 'bg-purple-600';
      case 'shopify': return 'bg-green-600';
      case 'lowes': return 'bg-blue-800';
      case 'backmarket': return 'bg-neutral-900';
      default: return 'bg-gray-600';
    }
  };

  const sourceColor = getSourceColor();
  const isShopify = product.source === 'shopify';
  /**
   * A Shopify merchant can be checked out through Cart MCP. An external brand
   * cannot: the Catalog API proxies its own site (`shopifySource: 'external'`,
   * no variant GID, no checkout URL), so the shopper finishes on that site.
   */
  const isShopifyNative = isShopify && product.shopifySource !== 'external';
  const merchantLabel = product.sellerName ?? sourceLabel;

  const handleAddToCart = async () => {
    const unitPrice = displayPrice;
    if (!canPurchase) return;
    const selectedFromOtherProvider =
      selectedVariant !== undefined && selectedVariant.source !== product.source;
    const activeVariantId = selectedFromOtherProvider
      ? undefined
      : selectedVariant
        ? selectedVariant.id
        : product.variantId;
    const activeSellerDomain = selectedFromOtherProvider ? undefined : product.sellerDomain;
    const fallbackUrl =
      selectedVariant?.checkoutUrl ||
      selectedVariant?.productUrl ||
      product.checkoutUrl ||
      product.productUrl;
    if (unitPrice === undefined) {
      // A cart line needs a price. Target's catalog enumeration has none, so
      // refuse rather than putting a fabricated $0 item in the cart.
      console.warn('Add to Cart: product has no published price', { id: product.id });
      return;
    }
    if (!activeVariantId || !activeSellerDomain) {
      // Fall back to cart permalink if we don't have Cart MCP data
      console.warn('Add to Cart: missing Cart MCP data, opening merchant page', {
        variantId: activeVariantId,
        sellerDomain: activeSellerDomain,
        source: product.source,
      });
      window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    setCartState('creating');
    try {
      const response = await fetch('/api/shopify/cart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variantId: activeVariantId,
          quantity: 1,
          shopDomain: activeSellerDomain,
          context: { address_country: 'US' },
        }),
      });

      const data: CartResult = await response.json();

      if (data.success) {
        setCartResult(data);
        setCartState('created');

        // Persist the real merchant name (falling back to the title suffix).
        const merchantName =
          product.sellerName ||
          (product.name.includes(' — ')
            ? product.name.split(' — ').pop() || 'Shopify Merchant'
            : 'Shopify Merchant');
        addItem({
          productId: product.id,
          variantId: activeVariantId!,
          shopDomain: activeSellerDomain!,
          merchantName,
          title: selectedOptionSummary
            ? `${product.name} (${selectedOptionSummary})`
            : product.name,
          price: unitPrice,
          image: displayImage,
          quantity: 1,
          currency: data.cart?.currency || 'USD',
          continueUrl: data.cart!.continueUrl,
          cartId: data.cart!.id,
          source: 'shopify',
        });
        recordInteraction({ kind: 'add_to_cart', brand: product.brand });
      } else {
        // Cart MCP failed — fall back to cart permalink
        console.warn('Cart MCP failed, falling back to permalink:', data.error);
        window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
        setCartState('idle');
      }
    } catch (err) {
      console.error('Cart creation failed:', err);
      // Fall back to cart permalink on network error
      window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
      setCartState('idle');
    }
  };

  const handleProceedToCheckout = () => {
    const checkoutUrl = cartResult?.cart?.continueUrl;
    if (!checkoutUrl) return;
    recordInteraction({ kind: 'purchase', brand: product.brand });
    const cartId = cartResult?.cart?.id;
    const shopDomain = product.sellerDomain;
    // Convert the Cart MCP cart into a Checkout MCP session and hand off;
    // falls back to the cart continue_url if Checkout MCP is unavailable.
    if (cartId && shopDomain) {
      const merchantName =
        product.sellerName ||
        (product.name.includes(' — ') ? product.name.split(' — ').pop() : undefined);
      void startCheckout(shopDomain, cartId, checkoutUrl, merchantName);
    } else {
      window.open(checkoutUrl, '_blank', 'noopener,noreferrer');
    }
  };

  /**
   * Universal cart: non-Shopify retailers have no Cart/Checkout MCP, so we add
   * the product to Emporika's local cart and hand off to the product page at
   * checkout time.
   */
  const handleAddLocalToCart = () => {
    if (!canPurchase) return;
    if (displayPrice === undefined) {
      console.warn('Add to Cart: product has no published price', { id: product.id });
      return;
    }
    const retailer = getRetailerInfo(product.source);
    addItem({
      productId: product.id,
      shopDomain: product.source,
      merchantName: product.sellerName ?? retailer.label,
      title: selectedOptionSummary
        ? `${product.name} (${selectedOptionSummary})`
        : product.name,
      price: displayPrice,
      image: displayImage,
      quantity: 1,
      currency: 'USD',
      continueUrl: selectedVariant?.productUrl || product.productUrl,
      source: product.source,
    });
    recordInteraction({ kind: 'add_to_cart', brand: product.brand });
    setCartOpen(true);
  };

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div 
        className="bg-white dark:bg-[#242424] rounded-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 bg-white dark:bg-[#242424] border-b border-gray-200 dark:border-gray-800 p-4 flex items-center justify-between z-10">
          {isShopify && product.sellerName ? (
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex items-center gap-2 bg-gray-100 dark:bg-[#1a1a1a] text-gray-900 dark:text-gray-100 px-3 py-1 rounded-full text-sm font-semibold min-w-0">
                <MerchantLogo
                  domain={product.sellerDomain}
                  alt={product.sellerName}
                  size={18}
                  className="rounded-sm shrink-0"
                />
                <span className="truncate">{product.sellerName}</span>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium shrink-0 ${
                  isShopifyNative
                    ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400'
                    : 'bg-gray-100 dark:bg-[#1a1a1a] text-gray-600 dark:text-gray-400'
                }`}
                title={
                  isShopifyNative
                    ? 'Fulfilled via Shopify'
                    : `Sold by ${product.sellerName} — checkout happens on their site`
                }
              >
                <Image src="/shopify-logo.svg" alt="" width={12} height={12} className="rounded-sm" unoptimized />
                {isShopifyNative ? 'Shopify' : 'External'}
              </span>
            </div>
          ) : (
            <div className={`${sourceColor} text-white px-3 py-1 rounded-full text-sm font-medium flex items-center gap-2`}>
              {sourceFavicon && (
                <Image
                  src={sourceFavicon}
                  alt={`${sourceLabel} favicon`}
                  width={16}
                  height={16}
                  className="rounded-sm"
                  unoptimized
                />
              )}
              {sourceLabel}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-1.5">
            <BookmarkButton product={product} variant="pill" />
            <button
              onClick={onClose}
              className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition-colors"
              aria-label="Close modal"
            >
              <X size={24} className="text-gray-600 dark:text-gray-400" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-6 grid md:grid-cols-2 gap-6">
          {/* Image Section */}
          <div className="relative aspect-square bg-gray-50 dark:bg-[#1a1a1a] rounded-xl overflow-hidden">
            {displayImage && (
              <Image
                src={displayImage}
                alt={selectedOptionSummary ? `${decodeHtmlEntities(product.name)} — ${selectedOptionSummary}` : product.name}
                fill
                className="object-contain p-8"
                sizes="(max-width: 768px) 100vw, 50vw"
                quality={90}
                unoptimized
              />
            )}
            {discount > 0 && (
              <div className="absolute top-4 left-4 bg-white dark:bg-[#242424] text-red-600 dark:text-red-500 px-3 py-1 rounded-lg text-sm font-semibold shadow-md">
                {discount}% OFF
              </div>
            )}
          </div>

          {/* Details Section */}
          <div className="flex flex-col gap-4">
            <div>
              <h2 className="text-2xl font-semibold text-gray-900 dark:text-gray-100 mb-2">
                {decodeHtmlEntities(product.name)}
              </h2>

              {product.brand && (
                <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">
                  Brand: <span className="font-medium text-gray-700 dark:text-gray-300">{product.brand}</span>
                </p>
              )}
              
              {product.customerRating && (
                <div className="flex items-center gap-2 mb-3">
                  <div className="flex items-center gap-1">
                    <Star className="fill-yellow-400 text-yellow-400" size={18} />
                    <span className="text-lg font-medium text-gray-900 dark:text-gray-100">
                      {product.customerRating.toFixed(1)}
                    </span>
                  </div>
                  {product.reviewCount && (
                    <span className="text-sm text-gray-500 dark:text-gray-400">
                      ({product.reviewCount.toLocaleString()} reviews)
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Price Section */}
            <div className="border-t border-b border-gray-200 dark:border-gray-700 py-4">
              <div className="flex items-baseline gap-3">
                <span className="text-3xl font-bold text-gray-900 dark:text-white">
                  {formatPrice(displayPrice)}
                </span>
                {discount > 0 && displayOriginalPrice && (
                  <span className="text-lg text-gray-500 dark:text-gray-400 line-through">
                    {formatPrice(displayOriginalPrice)}
                  </span>
                )}
              </div>
              {discount > 0 && (
                <p className="text-sm text-green-600 dark:text-green-400 mt-1">
                  You save {formatPrice((displayOriginalPrice ?? 0) - (displayPrice ?? 0))} ({discount}%)
                </p>
              )}
            </div>

            {/* Variant options: colour swatches and size buttons */}
            {(colorValues.length > 0 || sizeValues.length > 0) && (
              <div className="space-y-4">
                {colorValues.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Color{selectedColor ? `: ${selectedColor}` : ''}
                    </h3>
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Color options">
                      {colorValues.map((color) => {
                        const active =
                          !!selectedColor &&
                          normalizeAxisValue(selectedColor) === normalizeAxisValue(color);
                        const status = optionStatus('color', color);
                        const unavailable = status === 'out_of_stock' || status === 'none';
                        return (
                          <button
                            key={color}
                            type="button"
                            onClick={() => handleSelectColor(color)}
                            aria-pressed={active}
                            aria-label={`${color} — ${optionStatusLabel(status)}`}
                            title={`${color} — ${optionStatusLabel(status)}`}
                            className={`relative h-10 w-10 rounded-full border-2 transition-all ${
                              active
                                ? 'border-gray-900 dark:border-white ring-2 ring-gray-900/20 dark:ring-white/20'
                                : 'border-gray-200 dark:border-[#4a4a4a] hover:border-gray-400'
                            } ${unavailable ? 'opacity-45' : ''}`}
                          >
                            <span
                              className="absolute inset-0.5 rounded-full border border-black/10"
                              style={{ background: colorSwatchBackground(color) }}
                            />
                            {active && (
                              <CheckCircle2
                                size={16}
                                className={`absolute -bottom-0.5 -right-0.5 drop-shadow ${
                                  isLightSwatch(color) ? 'text-gray-900' : 'text-white'
                                }`}
                              />
                            )}
                            {unavailable && (
                              <span
                                aria-hidden="true"
                                className="absolute inset-0 flex items-center justify-center"
                              >
                                <span className="h-[2px] w-7 rotate-45 rounded bg-red-500/90" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {selectedColor && (
                      <p
                        className={`text-xs font-medium ${
                          optionStatus('color', selectedColor) === 'none'
                            ? 'text-red-600 dark:text-red-400'
                            : availabilityTone(optionStatus('color', selectedColor) as VariantAvailability)
                        }`}
                      >
                        {selectedColor}: {optionStatusLabel(optionStatus('color', selectedColor))}
                      </p>
                    )}
                  </div>
                )}

                {sizeValues.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Size{selectedSize ? `: ${selectedSize}` : ''}
                    </h3>
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Size options">
                      {sizeValues.map((size) => {
                        const active =
                          !!selectedSize &&
                          normalizeAxisValue(selectedSize) === normalizeAxisValue(size);
                        const status = optionStatus('size', size);
                        const unavailable = status === 'out_of_stock' || status === 'none';
                        return (
                          <button
                            key={size}
                            type="button"
                            onClick={() => handleSelectSize(size)}
                            aria-pressed={active}
                            aria-label={`${size} — ${optionStatusLabel(status)}`}
                            title={`${size} — ${optionStatusLabel(status)}`}
                            className={`min-w-[44px] rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                              active
                                ? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
                                : 'border-gray-200 text-gray-700 hover:border-gray-400 dark:border-[#4a4a4a] dark:text-gray-300'
                            } ${unavailable ? 'opacity-45' : ''}`}
                          >
                            <span className={unavailable ? 'line-through' : undefined}>{size}</span>
                          </button>
                        );
                      })}
                    </div>
                    {selectedSize && (
                      <p
                        className={`text-xs font-medium ${
                          optionStatus('size', selectedSize) === 'none'
                            ? 'text-red-600 dark:text-red-400'
                            : availabilityTone(optionStatus('size', selectedSize) as VariantAvailability)
                        }`}
                      >
                        {selectedSize}: {optionStatusLabel(optionStatus('size', selectedSize))}
                      </p>
                    )}
                  </div>
                )}

                {selectionUnavailable && (
                  <p className="text-xs font-medium text-red-600 dark:text-red-400">
                    {selectedOptionSummary} isn&apos;t available from this retailer.
                  </p>
                )}
              </div>
            )}

            {/* Shipping Information */}
            {product.shipping && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Shipping</h3>
                <div className="flex flex-wrap gap-2">
                  {product.shipping.freeShipping && (
                    <div className="flex items-center gap-2 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 px-3 py-2 rounded-lg text-sm font-medium">
                      <Truck size={16} />
                      <span>Free Shipping</span>
                    </div>
                  )}
                  
                  {product.shipping.label && (
                    <div className="flex items-center gap-2 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 px-3 py-2 rounded-lg text-sm font-medium">
                      <Zap size={16} />
                      <span>{product.shipping.label}</span>
                    </div>
                  )}

                  {product.shipping.twoDay && !product.shipping.label && (
                    <div className="flex items-center gap-2 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 px-3 py-2 rounded-lg text-sm font-medium">
                      <Zap size={16} />
                      <span>2-Day Delivery</span>
                    </div>
                  )}

                  {product.shipping.originCountry && (
                    <div className="flex items-center gap-2 bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-300 px-3 py-2 rounded-lg text-sm">
                      <Truck size={16} />
                      <span>Ships from {product.shipping.originCountry}</span>
                    </div>
                  )}
                  
                  {product.shipping.levels && product.shipping.levels.length > 0 && (
                    <div className="space-y-1">
                      {product.shipping.levels.map((level, idx) => (
                        <div key={idx} className="flex items-center gap-2 bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 px-3 py-2 rounded-lg text-sm font-medium">
                          <Package size={16} />
                          <span>{level.name}</span>
                          {level.price === 0 ? (
                            <span className="font-semibold">Free</span>
                          ) : (
                            <span>${level.price.toFixed(2)}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  
                  {product.shipping.estimatedDates?.min && product.shipping.estimatedDates?.max && (
                    <div className="flex items-center gap-2 bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-400 px-3 py-2 rounded-lg text-sm">
                      <Truck size={16} />
                      <span>
                        Estimated delivery: {new Date(product.shipping.estimatedDates.min).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                        {' - '}
                        {new Date(product.shipping.estimatedDates.max).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Specifications + Description */}
            {(specifications.length > 0 || featureTags.length > 0 || descriptionText) && (
              <div className="space-y-3">
                {specifications.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Specifications
                    </h3>
                    <div className="grid grid-cols-1 gap-2 max-h-64 overflow-y-auto">
                      {specifications.map((spec, idx) => (
                        <div key={`${spec.label}-${idx}`} className="flex flex-col sm:flex-row sm:gap-2 text-sm">
                          <span className="font-medium text-gray-700 dark:text-gray-300 min-w-[140px]">
                            {spec.label}:
                          </span>
                          <span className="text-gray-600 dark:text-gray-400">
                            {spec.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {featureTags.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Features
                    </h3>
                    <div className="flex flex-wrap gap-1.5">
                      {featureTags.map((feature) => (
                        <span
                          key={feature}
                          className="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-700 dark:bg-white/10 dark:text-gray-300"
                        >
                          {feature}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {descriptionText && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Description
                    </h3>
                    <p className="text-sm text-gray-600 dark:text-gray-400 leading-relaxed whitespace-pre-line">
                      {descriptionText}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Availability */}
            {(variants.length > 0 || displayAvailability !== undefined) && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                  Availability{selectedVariant && selectedOptionSummary ? ` — ${selectedOptionSummary}` : ''}
                </h3>
                {selectionUnavailable ? (
                  <p className="text-sm font-medium text-red-600 dark:text-red-400">
                    Not available in this combination
                  </p>
                ) : displayAvailability ? (
                  <p className={`text-sm font-medium ${availabilityTone(displayAvailability)}`}>
                    {availabilityLabel(displayAvailability)}
                  </p>
                ) : (
                  <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                    Stock not reported
                  </p>
                )}
                {variants.length > 0 && !hasVariantSelection && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Select a color or size to check that option&apos;s stock.
                  </p>
                )}
                {selectedVariant?.sku && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    SKU: {selectedVariant.sku}
                  </p>
                )}
              </div>
            )}

            {/* Action buttons */}
            <div className="mt-auto space-y-2">
              {isShopify && !isShopifyNative && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {merchantLabel} sells outside Shopify, so this purchase finishes on their site.
                </p>
              )}
              {isShopifyNative ? (
                <>
                  {/* Shopify: Add to Cart via Cart MCP */}
                  {cartState === 'created' && cartResult?.cart ? (
                    <>
                      {/* Cart totals summary */}
                      <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3 space-y-2">
                        <div className="flex items-center gap-2 text-green-700 dark:text-green-400">
                          <CheckCircle2 size={18} />
                          <span className="font-semibold text-sm">Added to Cart</span>
                        </div>
                        {cartResult.cart.lineItems.map((li, i) => (
                          <div key={i} className="flex justify-between text-sm">
                            <span className="text-gray-600 dark:text-gray-400 truncate max-w-[200px]">
                              {li.title || 'Item'} × {li.quantity}
                            </span>
                            {li.price !== undefined && (
                              <span className="font-medium text-gray-900 dark:text-gray-100">
                                ${li.price.toFixed(2)}
                              </span>
                            )}
                          </div>
                        ))}
                        {cartResult.cart.totals.filter(t => t.type === 'total').map((t, i) => (
                          <div key={i} className="flex justify-between text-sm font-semibold border-t border-green-200 dark:border-green-800 pt-1.5">
                            <span className="text-gray-900 dark:text-gray-100">{t.label}</span>
                            <span className="text-gray-900 dark:text-gray-100">${t.amount.toFixed(2)}</span>
                          </div>
                        ))}
                        {cartResult.warnings && cartResult.warnings.length > 0 && (
                          <div className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                            <AlertCircle size={14} className="mt-0.5 shrink-0" />
                            <span>{cartResult.warnings[0].content}</span>
                          </div>
                        )}
                      </div>

                      {/* Proceed to Checkout button */}
                      <button
                        onClick={handleProceedToCheckout}
                        className="w-full bg-green-600 hover:bg-green-700 text-white font-semibold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2"
                      >
                        <ShoppingCart size={18} />
                        Proceed to Checkout
                      </button>

                      {/* View Cart button */}
                      <button
                        onClick={() => setCartOpen(true)}
                        className="w-full bg-white dark:bg-[#1a1a1a] hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-medium py-2.5 px-6 rounded-lg border border-gray-300 dark:border-gray-600 transition-colors text-sm"
                      >
                        View Cart
                      </button>
                    </>
                  ) : (
                    <>
                    {!canPurchase && (
                      <p className="text-xs font-medium text-red-600 dark:text-red-400">
                        {selectionUnavailable
                          ? 'This combination is not available.'
                          : 'This option is out of stock.'}
                      </p>
                    )}
                    <button
                      onClick={handleAddToCart}
                      disabled={cartState === 'creating' || !canPurchase}
                      className="w-full bg-green-600 hover:bg-green-700 disabled:bg-green-400 disabled:cursor-not-allowed text-white font-semibold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2"
                    >
                      {cartState === 'creating' ? (
                        <>
                          <Loader2 size={18} className="animate-spin" />
                          Creating Cart…
                        </>
                      ) : (
                        <>
                          <ShoppingCart size={18} />
                          Add to Cart
                        </>
                      )}
                    </button>
                    </>
                  )}

                  {/* Shopify: View Product Page (opens merchant's product page) */}
                  <a
                    href={selectedVariant?.productUrl || product.productUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full bg-white dark:bg-[#1a1a1a] hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-medium py-3 px-6 rounded-lg border border-gray-300 dark:border-gray-600 transition-colors flex items-center justify-center gap-2"
                  >
                    View Product Page
                    <ExternalLink size={16} />
                  </a>
                </>
              ) : (
                /* Non-Shopify: local cart (no Cart MCP) + direct product page */
                <>
                  <button
                    onClick={handleAddLocalToCart}
                    disabled={!canPurchase}
                    className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed text-white font-semibold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2"
                  >
                    <ShoppingCart size={18} />
                    Add to Cart
                  </button>
                  {!canPurchase && (
                    <p className="text-xs font-medium text-red-600 dark:text-red-400">
                      {selectionUnavailable
                        ? 'This combination is not available.'
                        : 'This option is out of stock.'}
                    </p>
                  )}
                  <a
                    href={selectedVariant?.productUrl || product.productUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full bg-white dark:bg-[#1a1a1a] hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-medium py-3 px-6 rounded-lg border border-gray-300 dark:border-gray-600 transition-colors flex items-center justify-center gap-2"
                  >
                    View on {isShopify ? merchantLabel : sourceLabel}
                    <ExternalLink size={18} />
                  </a>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
