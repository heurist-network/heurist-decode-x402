/**
 * Payment API routes for status checking and updates
 * These endpoints are used by the frontend to interact with payment tracking
 */

import { Router, Request, Response } from 'express';
import { paymentStorage } from '../services/payment-storage';
import { logger } from '../utils/logger';

const router = Router();

/**
 * GET /api/payment/status
 * Check payment status for a specific wallet and transaction hash
 */
router.get('/status', async (req: Request, res: Response) => {
    try {
        const { wallet, hash } = req.query;

        if (!wallet || !hash) {
            return res.status(400).json({
                error: 'Missing required parameters: wallet and hash'
            });
        }

        const walletAddress = wallet as string;
        const transactionHash = hash as string;

        logger.info('PAYMENT-STATUS', `Checking payment status for wallet ${walletAddress}, hash ${transactionHash.substring(0, 20)}...`);

        // Check if payment exists and get its status
        const transaction = await paymentStorage.getPaymentByHash(walletAddress, transactionHash);

        if (!transaction) {
            // Payment doesn't exist
            logger.info('PAYMENT-STATUS', 'Payment not found');
            return res.json({
                exists: false,
                job_status: null
            });
        }

        // Return payment status
        logger.info('PAYMENT-STATUS', `Payment found - Job Status: ${transaction.job_status}, TX Status: ${transaction.transaction_status}`);

        return res.json({
            exists: true,
            job_status: transaction.job_status,
            transaction_status: transaction.transaction_status,
            job_completed_at: transaction.job_completed_at,
            amount: transaction.amount,
            endpoint: transaction.endpoint,
            url: transaction.url,
            error_message: transaction.error_message
        });

    } catch (error: any) {
        logger.error('PAYMENT-STATUS', 'Error checking payment status', error);
        return res.status(500).json({
            error: 'Failed to check payment status',
            message: error.message
        });
    }
});

/**
 * POST /api/payment/update
 * Update payment job status (used by frontend when job completes)
 */
router.post('/update', async (req: Request, res: Response) => {
    try {
        const { wallet, transaction_hash, job_status, job_completed_at, error_message } = req.body;

        if (!wallet || !transaction_hash || !job_status) {
            return res.status(400).json({
                error: 'Missing required parameters: wallet, transaction_hash, and job_status'
            });
        }

        logger.info('PAYMENT-UPDATE', `Updating payment status for wallet ${wallet}, hash ${transaction_hash.substring(0, 20)}..., job_status: ${job_status}`);

        // Get existing transaction
        const existingTx = await paymentStorage.getPaymentByHash(wallet, transaction_hash);

        if (!existingTx) {
            logger.warn('PAYMENT-UPDATE', 'Transaction not found, cannot update');
            return res.status(404).json({
                error: 'Transaction not found'
            });
        }

        // Update the payment record
        const paymentRecord = {
            wallet: wallet,
            amount: existingTx.amount,
            url: existingTx.url,
            payment_network: existingTx.payment_network,
            datetime: existingTx.datetime,
            filepath: existingTx.filepath,
            payment_hash: transaction_hash,
            endpoint: existingTx.endpoint,
            job_id: existingTx.job_id,
            transaction_success: existingTx.transaction_status === 'success',
            job_success: job_status === 'success',
            job_completed_at: job_completed_at || new Date().toISOString(),
            error_message: error_message || null
        };

        // Record the updated payment
        await paymentStorage.recordPayment(paymentRecord);

        logger.info('PAYMENT-UPDATE', `Payment updated successfully - Job Status: ${job_status}`);

        return res.json({
            success: true,
            message: 'Payment status updated successfully'
        });

    } catch (error: any) {
        logger.error('PAYMENT-UPDATE', 'Error updating payment status', error);
        return res.status(500).json({
            error: 'Failed to update payment status',
            message: error.message
        });
    }
});

/**
 * GET /api/payment/validate
 * Validate if a payment can be used (not already used successfully)
 */
router.get('/validate', async (req: Request, res: Response) => {
    try {
        const { wallet, hash } = req.query;

        if (!wallet || !hash) {
            return res.status(400).json({
                error: 'Missing required parameters: wallet and hash'
            });
        }

        const walletAddress = wallet as string;
        const transactionHash = hash as string;

        logger.info('PAYMENT-VALIDATE', `Validating payment for wallet ${walletAddress}, hash ${transactionHash.substring(0, 20)}...`);

        // Check if payment can be reused
        const result = await paymentStorage.canReusePaymentHash(walletAddress, transactionHash);

        if (result.canReuse) {
            logger.info('PAYMENT-VALIDATE', `Payment can be used: ${result.reason || 'New payment'}`);
            return res.json({
                can_use: true,
                reason: result.reason || 'Payment can be used',
                existing_transaction: result.existingTransaction
            });
        } else {
            logger.info('PAYMENT-VALIDATE', `Payment cannot be used: ${result.reason}`);
            return res.json({
                can_use: false,
                reason: result.reason,
                existing_transaction: result.existingTransaction
            });
        }

    } catch (error: any) {
        logger.error('PAYMENT-VALIDATE', 'Error validating payment', error);
        return res.status(500).json({
            error: 'Failed to validate payment',
            message: error.message
        });
    }
});

export default router;