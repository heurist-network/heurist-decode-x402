/**
 * API Authentication Middleware
 * Validates API requests from the frontend using HMAC signatures
 */

import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { logger } from '../utils/logger';

// Extend Express Request type
export interface AuthenticatedRequest extends Request {
  isAuthenticated?: boolean;
}

/**
 * Generate HMAC signature for request validation
 */
export function generateSignature(payload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
}

/**
 * Verify HMAC signature
 */
export function verifySignature(
  payload: string,
  signature: string,
  secret: string
): boolean {
  const expectedSignature = generateSignature(payload, secret);
  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(expectedSignature)
  );
}

/**
 * API Authentication Middleware
 * Validates requests using HMAC signatures
 */
export function authenticateAPIRequest(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const apiSecret = process.env.API_SECRET_KEY;

  if (!apiSecret || apiSecret === 'your_secure_api_secret_key_here_change_this_in_production') {
    logger.warn('API-AUTH', '⚠️  API_SECRET_KEY not configured properly');
    res.status(500).json({
      error: 'Server Configuration Error',
      message: 'API authentication not configured'
    });
    return;
  }

  // Get authentication headers
  const timestamp = req.headers['x-timestamp'] as string;
  const signature = req.headers['x-signature'] as string;
  const walletAddress = req.headers['x-wallet-address'] as string;
  const transactionHash = req.headers['x-transaction-hash'] as string;

  // Validate required headers
  if (!timestamp || !signature) {
    logger.warn('API-AUTH', 'Missing authentication headers', {
      hasTimestamp: !!timestamp,
      hasSignature: !!signature,
      ip: req.ip,
      path: req.path
    });
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing authentication headers'
    });
    return;
  }

  // Check timestamp freshness (5 minute window)
  const requestTime = parseInt(timestamp, 10);
  const now = Date.now();
  const timeDiff = Math.abs(now - requestTime);
  const maxTimeDiff = 5 * 60 * 1000; // 5 minutes

  if (timeDiff > maxTimeDiff) {
    logger.warn('API-AUTH', 'Request timestamp expired', {
      requestTime,
      now,
      timeDiff,
      ip: req.ip
    });
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Request timestamp expired. Please retry.'
    });
    return;
  }

  // Create payload for signature verification
  // Include: timestamp + method + path + wallet + txHash
  // Use full path including base URL (e.g., /v1/decode not just /decode)
  const fullPath = req.baseUrl + req.path;
  const payload = [
    timestamp,
    req.method,
    fullPath,
    walletAddress || '',
    transactionHash || ''
  ].join('|');

  // Verify signature
  try {
    const isValid = verifySignature(payload, signature, apiSecret);

    if (!isValid) {
      logger.warn('API-AUTH', 'Invalid signature', {
        ip: req.ip,
        path: req.path,
        wallet: walletAddress?.substring(0, 10)
      });
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid request signature'
      });
      return;
    }

    // Authentication successful
    req.isAuthenticated = true;
    logger.debug('API-AUTH', 'Request authenticated', {
      path: req.path,
      wallet: walletAddress?.substring(0, 10)
    });

    next();
  } catch (error) {
    logger.error('API-AUTH', 'Signature verification error', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to verify request'
    });
  }
}

/**
 * Optional authentication middleware
 * Allows requests through but marks them as authenticated/unauthenticated
 */
export function optionalAuthentication(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const apiSecret = process.env.API_SECRET_KEY;
  const signature = req.headers['x-signature'] as string;
  const timestamp = req.headers['x-timestamp'] as string;

  if (!apiSecret || !signature || !timestamp) {
    req.isAuthenticated = false;
    next();
    return;
  }

  const walletAddress = req.headers['x-wallet-address'] as string;
  const transactionHash = req.headers['x-transaction-hash'] as string;

  const fullPath = req.baseUrl + req.path;
  const payload = [
    timestamp,
    req.method,
    fullPath,
    walletAddress || '',
    transactionHash || ''
  ].join('|');

  try {
    req.isAuthenticated = verifySignature(payload, signature, apiSecret);
  } catch {
    req.isAuthenticated = false;
  }

  next();
}
