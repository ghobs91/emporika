'use client';

import { UnifiedProduct } from '@/types/unified';
import { X, Star, Truck, Zap, Package, ExternalLink, ShoppingCart, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useState } from 'react';
import { useCart } from '@/context/CartContext';
import { useMerchantCheckout } from '@/hooks/useMerchantCheckout';
import { recordInteraction } from '@/lib/learning';
import { getRetailerInfo } from '@/lib/retailer';
import MerchantLogo from '@/components/MerchantLogo';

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
  const { addItem, setIsOpen: setCartOpen } = useCart();
  const { startCheckout } = useMerchantCheckout();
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

  const discount = product.originalPrice && typeof product.price === 'number' && product.originalPrice > product.price
    ? Math.round(((product.originalPrice - product.price) / product.originalPrice) * 100)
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
    const unitPrice = product.price;
    if (unitPrice === undefined) {
      // A cart line needs a price. Target's catalog enumeration has none, so
      // refuse rather than putting a fabricated $0 item in the cart.
      console.warn('Add to Cart: product has no published price', { id: product.id });
      return;
    }
    if (!product.variantId || !product.sellerDomain) {
      // Fall back to cart permalink if we don't have Cart MCP data
      console.warn('Add to Cart: missing Cart MCP data, opening merchant page', {
        variantId: product.variantId,
        sellerDomain: product.sellerDomain,
        source: product.source,
      });
      window.open(product.checkoutUrl || product.productUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    setCartState('creating');
    try {
      const response = await fetch('/api/shopify/cart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variantId: product.variantId,
          quantity: 1,
          shopDomain: product.sellerDomain,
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
          variantId: product.variantId!,
          shopDomain: product.sellerDomain!,
          merchantName,
          title: product.name,
          price: unitPrice,
          image: product.image,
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
        window.open(product.checkoutUrl || product.productUrl, '_blank', 'noopener,noreferrer');
        setCartState('idle');
      }
    } catch (err) {
      console.error('Cart creation failed:', err);
      // Fall back to cart permalink on network error
      window.open(product.checkoutUrl || product.productUrl, '_blank', 'noopener,noreferrer');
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
    if (product.price === undefined) {
      console.warn('Add to Cart: product has no published price', { id: product.id });
      return;
    }
    const retailer = getRetailerInfo(product.source);
    addItem({
      productId: product.id,
      shopDomain: product.source,
      merchantName: product.sellerName ?? retailer.label,
      title: product.name,
      price: product.price,
      image: product.image,
      quantity: 1,
      currency: 'USD',
      continueUrl: product.productUrl,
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
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition-colors"
            aria-label="Close modal"
          >
            <X size={24} className="text-gray-600 dark:text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 grid md:grid-cols-2 gap-6">
          {/* Image Section */}
          <div className="relative aspect-square bg-gray-50 dark:bg-[#1a1a1a] rounded-xl overflow-hidden">
            {product.image && (
              <Image
                src={product.image}
                alt={product.name}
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
                  {formatPrice(product.price)}
                </span>
                {discount > 0 && product.originalPrice && (
                  <span className="text-lg text-gray-500 dark:text-gray-400 line-through">
                    {formatPrice(product.originalPrice)}
                  </span>
                )}
              </div>
              {discount > 0 && (
                <p className="text-sm text-green-600 dark:text-green-400 mt-1">
                  You save {formatPrice((product.originalPrice ?? 0) - (product.price ?? 0))} ({discount}%)
                </p>
              )}
            </div>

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
                  
                  {product.shipping.twoDay && (
                    <div className="flex items-center gap-2 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 px-3 py-2 rounded-lg text-sm font-medium">
                      <Zap size={16} />
                      <span>2-Day Delivery</span>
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
            {product.availableOnline !== undefined && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Availability</h3>
                <p className={`text-sm font-medium ${product.availableOnline ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                  {product.availableOnline ? 'In Stock' : 'Out of Stock'}
                </p>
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
                    <button
                      onClick={handleAddToCart}
                      disabled={cartState === 'creating'}
                      className="w-full bg-green-600 hover:bg-green-700 disabled:bg-green-400 text-white font-semibold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2"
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
                  )}

                  {/* Shopify: View Product Page (opens merchant's product page) */}
                  <a
                    href={product.productUrl}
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
                    className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2"
                  >
                    <ShoppingCart size={18} />
                    Add to Cart
                  </button>
                  <a
                    href={product.productUrl}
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
