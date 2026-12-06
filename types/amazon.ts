// ── Amazon Product Advertising API 5.0 types ────────────────────────────
//
// Field names come from Amazon's own published SDK
// (`paapi5-nodejs-sdk`, src/model/*), which is the same contract the API
// enforces. Everything here is optional except the identifiers, because the
// response only contains the resources that were requested.

/** `{ Amount, Currency }` — used by MinPrice / MaxPrice on the request. */
export interface AmazonPriceFilter {
  Amount: number;
  Currency: string;
}

/** `OfferPrice` — what a listing actually costs. */
export interface AmazonOfferPrice {
  Amount?: number;
  Currency?: string;
  DisplayAmount?: string;
  PricePerUnit?: number;
  Savings?: {
    Amount?: number;
    Currency?: string;
    DisplayAmount?: string;
    Percentage?: number;
  };
}

export interface AmazonImageSize {
  URL?: string;
  Height?: number;
  Width?: number;
}

export interface AmazonImages {
  Primary?: { Small?: AmazonImageSize; Medium?: AmazonImageSize; Large?: AmazonImageSize };
  Variants?: Array<{
    Small?: AmazonImageSize;
    Medium?: AmazonImageSize;
    Large?: AmazonImageSize;
  }>;
}

/** `MultiValuedAttribute` / `SingleStringValuedAttribute` share this shape. */
export interface AmazonValuedAttribute {
  DisplayValue?: string;
  Label?: string;
  Locale?: string;
}

export interface AmazonItemInfo {
  Title?: AmazonValuedAttribute;
  ByLineInfo?: {
    Brand?: AmazonValuedAttribute;
    Manufacturer?: AmazonValuedAttribute;
    Contributors?: AmazonValuedAttribute[];
  };
  Classifications?: {
    Binding?: AmazonValuedAttribute;
    ProductGroup?: AmazonValuedAttribute;
  };
  ExternalIds?: {
    UPCs?: AmazonValuedAttribute[];
    EANs?: AmazonValuedAttribute[];
    ISBNs?: AmazonValuedAttribute[];
  };
  Features?: { DisplayValues?: string[]; Label?: string; Locale?: string };
  ManufactureInfo?: {
    ItemPartNumber?: AmazonValuedAttribute;
    Model?: AmazonValuedAttribute;
  };
  ProductInfo?: {
    Color?: AmazonValuedAttribute;
    IsAdultProduct?: boolean;
    ItemDimensions?: Record<string, unknown>;
    Size?: AmazonValuedAttribute;
    UnitCount?: AmazonValuedAttribute;
  };
  TechnicalInfo?: Record<string, unknown>;
}

export interface AmazonOfferListing {
  Id?: string;
  Price?: AmazonOfferPrice;
  /** `New` | `Used` | `Refurbished` | `Collectible` */
  Condition?: string;
  SubCondition?: string;
  SavingBasis?: AmazonOfferPrice;
  Availability?: { Type?: string; Message?: string; MinOrderQuantity?: number; MaxOrderQuantity?: number };
  DeliveryInfo?: {
    IsAmazonFulfilled?: boolean;
    IsFreeShippingEligible?: boolean;
    IsPrimeEligible?: boolean;
    ShippingCharges?: Array<{ Amount?: number; Currency?: string; DisplayAmount?: string }>;
  };
  MerchantInfo?: { Name?: string; Id?: string };
  IsBuyBoxWinner?: boolean;
  ViolatesMAP?: boolean;
}

export interface AmazonOffers {
  Listings?: AmazonOfferListing[];
  Summaries?: Array<{
    Condition?: { Value?: string };
    LowestPrice?: AmazonOfferPrice;
    HighestPrice?: AmazonOfferPrice;
    OfferCount?: number;
  }>;
}

export interface AmazonBrowseNode {
  Id?: string;
  DisplayName?: string;
  ContextFreeName?: string;
  IsRoot?: boolean;
  Ancestor?: AmazonBrowseNode;
}

export interface AmazonItem {
  ASIN: string;
  ParentASIN?: string;
  DetailPageURL?: string;
  Images?: AmazonImages;
  ItemInfo?: AmazonItemInfo;
  Offers?: AmazonOffers;
  BrowseNodeInfo?: {
    BrowseNodes?: AmazonBrowseNode[];
    WebsiteSalesRank?: { SalesRank?: number; DisplayName?: string };
  };
  CustomerReviews?: {
    Count?: number;
    StarRating?: { Value?: number };
  };
  Score?: number;
}

/** PA-API answers with this envelope; `Errors` may accompany partial results. */
export interface AmazonSearchItemsResponse {
  SearchResult?: {
    TotalResultCount?: number;
    SearchURL?: string;
    Items?: AmazonItem[];
  };
  Errors?: Array<{ Code?: string; Message?: string }>;
}

/** `SearchItems` request body (the subset this app sends). */
export interface AmazonSearchItemsRequest {
  Keywords: string;
  PartnerTag: string;
  PartnerType: 'Associates';
  Marketplace: string;
  ItemCount: number;
  ItemPage?: number;
  Resources: string[];
  MinPrice?: AmazonPriceFilter;
  MaxPrice?: AmazonPriceFilter;
  Condition?: 'Any' | 'New' | 'Used' | 'Refurbished' | 'Collectible';
  SearchIndex?: string;
  SortBy?: 'Relevance' | 'Price:LowToHigh' | 'Price:HighToLow' | 'NewestArrivals' | 'AvgCustomerReviews' | 'Featured';
  BrowseNodeId?: string;
}
