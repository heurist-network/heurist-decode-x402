/**
 * x402 Payment Verification Middleware
 * Checks for payment before allowing API access
 */

import { Request, Response, NextFunction } from 'express';
import { x402Service } from '../services/x402-payment';
import { paymentStorage } from '../services/payment-storage';
import { logger } from '../utils/logger';

export interface PaymentRequest extends Request {
  paymentVerified?: boolean;
  transactionHash?: string;
  walletAddress?: string;
}

/**
 * Middleware to verify x402 payment
 * Returns HTTP 402 if payment is missing or invalid
 *
 * NOTE: We rely on R2 storage as the single source of truth for payment tracking.
 * No in-memory caching is used to avoid issues with server restarts and false rejections.
 */
export async function verifyPayment(
  req: PaymentRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Extract payment information from headers
    // API authentication is already handled by api-auth middleware
    const transactionHash = req.headers['x-transaction-hash'] as string;
    const walletAddress = req.headers['x-wallet-address'] as string;

    console.log('[PAYMENT-VERIFY] Headers:', {
      transactionHash,
      walletAddress,
      allHeaders: Object.keys(req.headers)
    });

    logger.x402('Payment verification requested', {
      hasTransactionHash: !!transactionHash,
      hasWalletAddress: !!walletAddress,
      path: req.path
    });

    // Check if transaction hash is provided
    if (!transactionHash) {
      logger.x402('No payment provided - returning 402');
      const headers = x402Service.getX402Headers();

      res.status(402).set(headers as any).json({
        error: 'Payment Required',
        message: 'This API requires payment to access',
        payment_info: x402Service.getPaymentInfo(),
        instructions: [
          `1. Send ${headers['X-Payment-Amount']} ${headers['X-Payment-Currency']} to ${headers['X-Payment-Recipient']}`,
          `2. Wait for transaction confirmation on ${headers['X-Payment-Network']}`,
          '3. Include transaction hash in X-Transaction-Hash header',
          '4. Include wallet address in X-Wallet-Address header',
          '5. Retry your request'
        ]
      });
      return;
    }

    // Check if wallet address is provided
    if (!walletAddress) {
      logger.warn('PAYMENT', 'Missing wallet address');
      res.status(400).json({
        error: 'Bad Request',
        message: 'X-Wallet-Address header is required'
      });
      return;
    }

    // Check R2 storage for payment hash reuse (single source of truth)
    if (paymentStorage.isEnabled()) {
      try {
        const reuseCheck = await paymentStorage.canReusePaymentHash(walletAddress, transactionHash);

        if (!reuseCheck.canReuse) {
          logger.warn('PAYMENT', 'Payment hash already used for successful job', {
            transactionHash,
            wallet: walletAddress,
            previousJob: reuseCheck.existingTransaction?.job_id
          });

          res.status(403).json({
            error: 'Payment Already Used',
            message: reuseCheck.reason || 'This payment has already been used for a successful job',
            previous_job: {
              job_id: reuseCheck.existingTransaction?.job_id,
              completed_at: reuseCheck.existingTransaction?.job_completed_at,
              url: reuseCheck.existingTransaction?.url,
              endpoint: reuseCheck.existingTransaction?.endpoint
            }
          });
          return;
        }

        // If hash exists but job failed or is pending, log that we're allowing retry
        if (reuseCheck.existingTransaction) {
          logger.info('PAYMENT', 'Allowing payment hash retry for failed/pending job', {
            transactionHash,
            wallet: walletAddress,
            previousStatus: reuseCheck.existingTransaction.job_status,
            previousJob: reuseCheck.existingTransaction.job_id
          });
        } else {
          logger.info('PAYMENT', 'Fresh payment hash - proceeding with verification', {
            transactionHash,
            wallet: walletAddress
          });
        }
      } catch (error) {
        logger.error('PAYMENT', 'Error checking R2 for payment hash reuse', error);
        // Continue with blockchain verification even if R2 check fails
      }
    }

    // Verify payment on blockchain
    console.log('[PAYMENT-VERIFY] Verifying transaction on blockchain:', transactionHash);
    const verification = await x402Service.verifyPayment(transactionHash);

    if (!verification.valid) {
      logger.warn('PAYMENT', 'Payment verification failed', {
        error: verification.error,
        hash: transactionHash
      });

      res.status(402).json({
        error: 'Payment Verification Failed',
        message: verification.error || 'Unable to verify payment',
        payment_info: x402Service.getPaymentInfo()
      });
      return;
    }

    logger.payment('Payment verified successfully', {
      transactionHash: verification.transactionHash,
      wallet: walletAddress
    });

    console.log('[PAYMENT-VERIFY] ✅ Payment verified - setting req properties');

    // Set payment information on request object for downstream use
    req.paymentVerified = true;
    req.transactionHash = verification.transactionHash;
    req.walletAddress = walletAddress;

    next();
  } catch (error) {
    logger.error('PAYMENT', 'Payment verification error', error);
    console.error('[PAYMENT-VERIFY] ❌ Error:', error);
    res.status(500).json({
      error: 'Payment Verification Error',
      message: 'An error occurred while verifying payment'
    });
  }
}

/**
 * Optional: Development mode bypass (disable in production!)
 */
export function bypassPaymentInDev(
  req: PaymentRequest,
  res: Response,
  next: NextFunction
): void {
  if (process.env.NODE_ENV === 'development' && process.env.BYPASS_PAYMENT === 'true') {
    logger.warn('PAYMENT', 'BYPASSING PAYMENT (Development mode only!)');
    req.paymentVerified = true;
    req.transactionHash = 'dev-bypass';
    next();
    return;
  }
  next();
}
