import { WalmartItemResponse, WalmartSearchParams, WalmartSearchResponse, WalmartTrendingResponse } from '@/types/walmart';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const WALMART_API_BASE = 'https://developer.api.walmart.com/api-proxy/service/affil/product/v2/search';
const WALMART_ITEMS_API = 'https://developer.api.walmart.com/api-proxy/service/affil/product/v2/items';
const WALMART_TRENDING_API = 'https://developer.api.walmart.com/api-proxy/service/affil/product/v2/trends';

export class WalmartAPI {
  private consumerId: string;
  private privateKey: string;
  private keyVersion: string;

  constructor(consumerId: string, keyVersion: string) {
    this.consumerId = consumerId;
    
    // Try to read private key from environment variable first (for Netlify)
    // Otherwise fall back to reading from file (for local development)
    if (process.env.WALMART_PRIVATE_KEY_BASE64) {
      this.privateKey = Buffer.from(process.env.WALMART_PRIVATE_KEY_BASE64, 'base64').toString('utf8');
    } else {
      const keyPath = path.join(process.cwd(), 'WM_IO_private_key.pem');
      try {
        this.privateKey = fs.readFileSync(keyPath, 'utf8');
      } catch {
        // Key file not found — Walmart API calls will fail with a clear error at runtime
        this.privateKey = '';
        console.warn('WM_IO_private_key.pem not found and WALMART_PRIVATE_KEY_BASE64 not set. Walmart API will not work.');
      }
    }
    
    this.keyVersion = keyVersion;
  }



  private generateSignature(consumerId: string, timestamp: string, keyVersion: string): string {
    try {
      // Create the string to sign: consumerId + timestamp + keyVersion
      const stringToSign = consumerId + '\n' + timestamp + '\n' + keyVersion + '\n';
      
      // Sign using RSA-SHA256
      const sign = crypto.createSign('RSA-SHA256');
      sign.update(stringToSign);
      sign.end();
      
      const signature = sign.sign(this.privateKey, 'base64');
      return signature;
    } catch (error) {
      console.error('Error generating signature:', error);
      console.error('Private key:', this.privateKey.substring(0, 50) + '...');
      throw error;
    }
  }

  /** Headers shared by every signed affiliate request. */
  private signedHeaders(timestamp: string, signature: string): Record<string, string> {
    return {
      'Accept': 'application/json',
      'WM_CONSUMER.ID': this.consumerId,
      'WM_CONSUMER.INTIMESTAMP': timestamp,
      'WM_SEC.KEY_VERSION': this.keyVersion,
      'WM_SEC.AUTH_SIGNATURE': signature,
      'WM_QOS.CORRELATION_ID': `${Date.now()}-${Math.random().toString(36).substring(7)}`,
    };
  }

  async searchProducts(params: WalmartSearchParams): Promise<WalmartSearchResponse> {
    const timestamp = Date.now().toString();
    const signature = this.generateSignature(this.consumerId, timestamp, this.keyVersion);

    const searchParams = new URLSearchParams({
      query: params.query,
      ...(params.sort && { sort: params.sort }),
      ...(params.order && { order: params.order }),
      ...(params.start !== undefined && { start: params.start.toString() }),
      ...(params.numItems && { numItems: params.numItems.toString() }),
      ...(params.categoryId && { categoryId: params.categoryId }),
    });

    const url = `${WALMART_API_BASE}?${searchParams.toString()}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'WM_CONSUMER.ID': this.consumerId,
        'WM_CONSUMER.INTIMESTAMP': timestamp,
        'WM_SEC.KEY_VERSION': this.keyVersion,
        'WM_SEC.AUTH_SIGNATURE': signature,
        'WM_QOS.CORRELATION_ID': `${Date.now()}-${Math.random().toString(36).substring(7)}`,
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Walmart API error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    return response.json();
  }

  /**
   * Item detail lookup.
   *
   * Search rows omit the fields that prove a markdown: item detail adds
   * `strikeThroughPrice` (Walmart's own struck-through "was" price) plus the
   * per-item clearance/flash/daily flags. One request per item id; bulk lookup
   * is not exposed by this API version.
   */
  async getItem(itemId: number | string): Promise<WalmartItemResponse> {
    const timestamp = Date.now().toString();
    const signature = this.generateSignature(this.consumerId, timestamp, this.keyVersion);

    const response = await fetch(`${WALMART_ITEMS_API}/${encodeURIComponent(String(itemId))}`, {
      method: 'GET',
      headers: this.signedHeaders(timestamp, signature),
      cache: 'no-store',
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Walmart item API error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    return response.json();
  }

  async getTrendingItems(): Promise<WalmartTrendingResponse> {
    const timestamp = Date.now().toString();
    const signature = this.generateSignature(this.consumerId, timestamp, this.keyVersion);

    const response = await fetch(WALMART_TRENDING_API, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'WM_CONSUMER.ID': this.consumerId,
        'WM_CONSUMER.INTIMESTAMP': timestamp,
        'WM_SEC.KEY_VERSION': this.keyVersion,
        'WM_SEC.AUTH_SIGNATURE': signature,
        'WM_QOS.CORRELATION_ID': `${Date.now()}-${Math.random().toString(36).substring(7)}`,
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Walmart API error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    return response.json();
  }
}

export const walmartAPI = new WalmartAPI(
  process.env.WALMART_CONSUMER_ID || '',
  process.env.WALMART_KEY_VERSION || '1'
);
