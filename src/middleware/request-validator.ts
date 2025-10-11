/**
 * Request Validation Middleware
 * Validates and sanitizes all incoming requests for security
 */

import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

/**
 * Validate Ethereum address format
 */
export function isValidEthereumAddress(address: string): boolean {
  if (!address) return false;
  return /^0x[a-fA-F0-9]{40}$/.test(address);
}

/**
 * Validate transaction hash format
 */
export function isValidTransactionHash(hash: string): boolean {
  if (!hash) return false;
  return /^0x[a-fA-F0-9]{64}$/.test(hash);
}

/**
 * Validate URL format (X/Twitter only)
 */
export function isValidXUrl(url: string): boolean {
  if (!url) return false;
  try {
    const urlObj = new URL(url);
    return (
      (urlObj.hostname === 'x.com' || urlObj.hostname === 'twitter.com') &&
      urlObj.pathname.length > 1
    );
  } catch {
    return false;
  }
}

/**
 * Validate decode request body
 */
export function validateDecodeRequest(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const { source, url } = req.body;

  // Validate source
  if (!source) {
    logger.warn('VALIDATION', 'Missing source field in request');
    res.status(400).json({
      error: 'Validation Error',
      message: 'Missing required field: source',
      field: 'source'
    });
    return;
  }

  if (!['x_video', 'x_space', 'audio_url'].includes(source)) {
    logger.warn('VALIDATION', `Invalid source: ${source}`);
    res.status(400).json({
      error: 'Validation Error',
      message: 'Invalid source. Must be one of: x_video, x_space, audio_url',
      field: 'source',
      provided: source
    });
    return;
  }

  // Validate URL
  if (!url) {
    logger.warn('VALIDATION', 'Missing url field in request');
    res.status(400).json({
      error: 'Validation Error',
      message: 'Missing required field: url',
      field: 'url'
    });
    return;
  }

  if (typeof url !== 'string') {
    logger.warn('VALIDATION', 'URL is not a string');
    res.status(400).json({
      error: 'Validation Error',
      message: 'URL must be a string',
      field: 'url'
    });
    return;
  }

  if (!isValidXUrl(url)) {
    logger.warn('VALIDATION', `Invalid X/Twitter URL: ${url}`);
    res.status(400).json({
      error: 'Validation Error',
      message: 'Invalid URL. Must be a valid X/Twitter URL (x.com or twitter.com)',
      field: 'url',
      provided: url
    });
    return;
  }

  // Validate optional fields
  if (req.body.captionFormats && !Array.isArray(req.body.captionFormats)) {
    logger.warn('VALIDATION', 'captionFormats is not an array');
    res.status(400).json({
      error: 'Validation Error',
      message: 'captionFormats must be an array',
      field: 'captionFormats'
    });
    return;
  }

  if (req.body.diarize !== undefined && typeof req.body.diarize !== 'boolean') {
    logger.warn('VALIDATION', 'diarize is not a boolean');
    res.status(400).json({
      error: 'Validation Error',
      message: 'diarize must be a boolean',
      field: 'diarize'
    });
    return;
  }

  if (req.body.redact && !['pii', 'numbers', 'pci'].includes(req.body.redact)) {
    logger.warn('VALIDATION', `Invalid redact value: ${req.body.redact}`);
    res.status(400).json({
      error: 'Validation Error',
      message: 'redact must be one of: pii, numbers, pci',
      field: 'redact'
    });
    return;
  }

  logger.info('VALIDATION', 'Request validated successfully', {
    source,
    url: url.substring(0, 50)
  });

  next();
}

/**
 * Validate payment headers
 */
export function validatePaymentHeaders(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const walletAddress = req.headers['x-wallet-address'] as string;
  const transactionHash = req.headers['x-transaction-hash'] as string;

  // Validate wallet address
  if (!walletAddress) {
    logger.warn('VALIDATION', 'Missing X-Wallet-Address header');
    res.status(400).json({
      error: 'Validation Error',
      message: 'Missing required header: X-Wallet-Address',
      required_headers: ['X-Wallet-Address', 'X-Transaction-Hash']
    });
    return;
  }

  if (!isValidEthereumAddress(walletAddress)) {
    logger.warn('VALIDATION', `Invalid wallet address format: ${walletAddress}`);
    res.status(400).json({
      error: 'Validation Error',
      message: 'Invalid Ethereum wallet address format. Must be 0x followed by 40 hex characters',
      header: 'X-Wallet-Address',
      provided: walletAddress
    });
    return;
  }

  // Validate transaction hash
  if (!transactionHash) {
    logger.warn('VALIDATION', 'Missing X-Transaction-Hash header');
    res.status(400).json({
      error: 'Validation Error',
      message: 'Missing required header: X-Transaction-Hash',
      required_headers: ['X-Wallet-Address', 'X-Transaction-Hash']
    });
    return;
  }

  if (!isValidTransactionHash(transactionHash)) {
    logger.warn('VALIDATION', `Invalid transaction hash format: ${transactionHash}`);
    res.status(400).json({
      error: 'Validation Error',
      message: 'Invalid transaction hash format. Must be 0x followed by 64 hex characters',
      header: 'X-Transaction-Hash',
      provided: transactionHash
    });
    return;
  }

  logger.info('VALIDATION', 'Payment headers validated successfully', {
    wallet: walletAddress,
    txHash: transactionHash
  });

  next();
}

/**
 * Sanitize string input (prevent injection)
 */
export function sanitizeString(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[<>]/g, '') // Remove angle brackets
    .replace(/javascript:/gi, '') // Remove javascript: protocol
    .replace(/on\w+=/gi, '') // Remove event handlers
    .trim()
    .substring(0, 1000); // Max 1000 chars
}

/**
 * Rate limiting per wallet (in-memory)
 */
const walletRequestCounts = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_WALLET = 10; // 10 requests per minute

export function rateLimitByWallet(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const walletAddress = req.headers['x-wallet-address'] as string;

  if (!walletAddress) {
    next();
    return;
  }

  const now = Date.now();
  const walletData = walletRequestCounts.get(walletAddress);

  if (!walletData || now > walletData.resetAt) {
    // New window
    walletRequestCounts.set(walletAddress, {
      count: 1,
      resetAt: now + RATE_LIMIT_WINDOW
    });
    next();
    return;
  }

  if (walletData.count >= MAX_REQUESTS_PER_WALLET) {
    logger.warn('RATE-LIMIT', `Rate limit exceeded for wallet: ${walletAddress}`, {
      count: walletData.count,
      limit: MAX_REQUESTS_PER_WALLET
    });
    res.status(429).json({
      error: 'Rate Limit Exceeded',
      message: `Too many requests. Maximum ${MAX_REQUESTS_PER_WALLET} requests per minute allowed.`,
      retry_after: Math.ceil((walletData.resetAt - now) / 1000)
    });
    return;
  }

  walletData.count++;
  next();
}

/**
 * Clean up old rate limit entries
 */
setInterval(() => {
  const now = Date.now();
  for (const [wallet, data] of walletRequestCounts.entries()) {
    if (now > data.resetAt) {
      walletRequestCounts.delete(wallet);
    }
  }
}, RATE_LIMIT_WINDOW);
