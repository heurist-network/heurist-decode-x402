/**
 * /v1/decode endpoint - Main API route with x402 protection
 * Proxies requests to the space-transcribe backend after payment verification
 */

import { Router, Response } from 'express';
import axios from 'axios';
import { PaymentRequest } from '../middleware/payment-verification';
import { validateDecodeRequest } from '../middleware/request-validator';
import { DecodeRequest, DecodeResponse } from '../types';
import { x402Service } from '../services/x402-payment';
import { paymentStorage } from '../services/payment-storage';
import { logger } from '../utils/logger';

const router = Router();

const BACKEND_URL = process.env.NEXT_BACKEND_URL || 'http://localhost:8855';
const PUBLIC_URL = process.env.PUBLIC_URL || 'https://transcribe.heurist.xyz';

/**
 * POST /v1/decode
 * Main decode endpoint - handles both X Spaces and X Videos
 */
router.post('/decode', validateDecodeRequest, async (req: PaymentRequest, res: Response) => {
  // Extract wallet address and transaction hash from request
  // These are set by the payment verification middleware
  const walletAddress = req.walletAddress || req.headers['x-wallet-address'] as string || 'unknown';
  const paymentHash = req.transactionHash || req.headers['x-transaction-hash'] as string || 'unknown';
  const paymentAmount = process.env.X402_PRICE || '0.01';
  const requestBody = req.body;

  console.log('');
  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║  DECODE REQUEST RECEIVED                                       ║');
  console.log('╠════════════════════════════════════════════════════════════════╣');
  console.log(`║  Timestamp:         ${new Date().toISOString().padEnd(42)} ║`);
  console.log(`║  Source:            ${(requestBody.source || 'unknown').padEnd(42)} ║`);
  console.log(`║  URL:               ${(requestBody.url ? requestBody.url.substring(0, 35) + '...' : 'unknown').padEnd(42)} ║`);
  console.log(`║  Wallet Address:    ${walletAddress.padEnd(42)} ║`);
  console.log(`║  Payment Hash:      ${paymentHash.substring(0, 20).padEnd(42)} ║`);
  console.log(`║  Full Payment Hash: ${paymentHash.padEnd(42)} ║`);
  console.log(`║  Payment Amount:    ${paymentAmount.padEnd(42)} USDC ║`);
  console.log(`║  Payment Verified:  ${(req.paymentVerified ? 'YES ✅' : 'NO ❌').padEnd(42)} ║`);
  console.log(`║  R2 Storage:        ${(paymentStorage.isEnabled() ? 'ENABLED ✅' : 'DISABLED ❌').padEnd(42)} ║`);
  console.log('╚════════════════════════════════════════════════════════════════╝');
  console.log('');

  // CRITICAL: R2 storage is REQUIRED for payment tracking
  if (!paymentStorage.isEnabled()) {
    console.log('');
    console.log('❌ ═══════════════════════════════════════════════════════════════');
    console.log('❌ CRITICAL ERROR: R2 STORAGE IS DISABLED');
    console.log('❌ Cannot process request without payment tracking!');
    console.log('❌ Check .env file for R2 credentials:');
    console.log('❌   - R2_ENDPOINT');
    console.log('❌   - R2_BUCKET');
    console.log('❌   - R2_ACCESS_KEY');
    console.log('❌   - R2_SECRET_KEY');
    console.log('❌ ═══════════════════════════════════════════════════════════════');
    console.log('');

    logger.error('DECODE', 'R2 storage disabled - cannot track payments');

    res.status(503).json({
      error: 'Service Unavailable',
      message: 'Payment tracking is disabled. Please configure R2 storage credentials.',
      details: {
        r2_enabled: false,
        required_env_vars: ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY', 'R2_SECRET_KEY'],
        action: 'Contact administrator to configure R2 storage'
      }
    });
    return;
  }

  try {
    const decodeRequest: DecodeRequest = req.body;
    const jobId = x402Service.generateJobId();

    logger.info('DECODE', 'Processing decode request', {
      jobId,
      source: decodeRequest.source,
      url: decodeRequest.url,
      wallet: walletAddress,
      paymentVerified: req.paymentVerified
    });

    if (!decodeRequest.url || !decodeRequest.source) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Missing required fields: url and source'
      });
      return;
    }

    if (!['x_video', 'x_space', 'audio_url'].includes(decodeRequest.source)) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'source must be one of: x_video, x_space, audio_url'
      });
      return;
    }

    // Record payment initiation BEFORE processing job with PENDING status
    const endpoint: 'space' | 'video' = decodeRequest.source === 'x_space' ? 'space' : 'video';
    const urlHash = decodeRequest.url.split('/').pop() || 'unknown';

    // Construct full URL for filepath (e.g., https://transcribe.heurist.xyz/x-vid/twitter_video_123.mp3)
    const filepath = endpoint === 'space'
      ? `${PUBLIC_URL}/space/twitter_space_${urlHash}.mp3`
      : `${PUBLIC_URL}/x-vid/twitter_video_${urlHash}.mp3`;

    // Record payment with PENDING status (R2 is guaranteed to be enabled at this point)
    console.log('');
    console.log('💾 ═══════════════════════════════════════════════════════════');
    console.log('💾 RECORDING PAYMENT WITH PENDING STATUS TO R2');
    console.log(`💾 Job ID:         ${jobId}`);
    console.log(`💾 Wallet:         ${walletAddress}`);
    console.log(`💾 Amount:         ${paymentAmount} USDC`);
    console.log(`💾 Payment Hash:   ${paymentHash}`);
    console.log(`💾 TX Success:     ${req.paymentVerified || false}`);
    console.log(`💾 Job Status:     PENDING (will update after job completes)`);
    console.log(`💾 URL:            ${decodeRequest.url}`);
    console.log(`💾 Network:        ${process.env.X402_NETWORK || 'base-sepolia'}`);
    console.log(`💾 Endpoint:       ${endpoint}`);
    console.log('💾 ═══════════════════════════════════════════════════════════');
    console.log('');

    try {
      const paymentRecord = {
        wallet: walletAddress,
        amount: paymentAmount,
        url: decodeRequest.url,
        payment_network: process.env.X402_NETWORK || 'base-sepolia',
        datetime: new Date().toISOString(),
        filepath: filepath,
        payment_hash: paymentHash,
        endpoint: endpoint,
        job_id: jobId,
        transaction_success: req.paymentVerified || false,
        job_success: false, // PENDING state - no job_completed_at means pending
        error_message: null
        // NOTE: job_completed_at is intentionally not set (undefined) to indicate PENDING status
      };

      console.log('💾 Calling paymentStorage.recordPayment()...');
      await paymentStorage.recordPayment(paymentRecord);
      console.log('✅ Payment successfully recorded with PENDING status to R2!');
      console.log('');
    } catch (storageError: any) {
      console.log('');
      console.log('❌ ═══════════════════════════════════════════════════════════');
      console.log('❌ CRITICAL ERROR: Failed to record payment initiation to R2!');
      console.log(`❌ Error Type:     ${storageError.name || 'Unknown'}`);
      console.log(`❌ Error Message:  ${storageError.message || 'No message'}`);
      console.log(`❌ Error Stack:    ${storageError.stack || 'No stack trace'}`);
      console.log('❌ ═══════════════════════════════════════════════════════════');
      console.log('');
      logger.error('DECODE', 'Failed to record payment initiation - CRITICAL', storageError);

      // Fail the request if we can't log the payment
      res.status(500).json({
        error: 'Payment Logging Failed',
        message: 'Failed to record payment to tracking system. Please try again.',
        details: {
          error: storageError.message,
          job_id: jobId
        }
      });
      return;
    }

    let result: any;
    let jobSuccess = false;
    let errorMessage: string | null = null;

    try {
      if (decodeRequest.source === 'x_space') {
        result = await processSpace(decodeRequest, jobId, walletAddress, paymentHash);
      } else if (decodeRequest.source === 'x_video') {
        result = await processVideo(decodeRequest, jobId, walletAddress, paymentHash);
      } else {
        res.status(400).json({
          error: 'Not Implemented',
          message: 'audio_url source type not yet implemented'
        });
        return;
      }

      jobSuccess = true;

      // Update payment record: PENDING → SUCCESS
      console.log('');
      console.log('💾 ═══════════════════════════════════════════════════════════');
      console.log('💾 UPDATING PAYMENT: PENDING → SUCCESS');
      console.log(`💾 Job ID:         ${jobId}`);
      console.log(`💾 Payment Hash:   ${paymentHash}`);
      console.log('💾 ═══════════════════════════════════════════════════════════');
      console.log('');

      try {
        const updatedRecord = {
          wallet: walletAddress,
          amount: paymentAmount,
          url: decodeRequest.url,
          payment_network: process.env.X402_NETWORK || 'base-sepolia',
          datetime: new Date().toISOString(),
          filepath: filepath,
          payment_hash: paymentHash,
          endpoint: endpoint,
          job_id: jobId,
          transaction_success: req.paymentVerified || false,
          job_success: true, // Mark as successful
          job_completed_at: new Date().toISOString(), // Set completion time
          error_message: null
        };

        console.log('💾 Calling paymentStorage.recordPayment() for SUCCESS update...');
        await paymentStorage.recordPayment(updatedRecord);
        console.log('✅ Payment status successfully updated to SUCCESS in R2!');
        console.log('');
      } catch (storageError: any) {
        console.log('');
        console.log('❌ ═══════════════════════════════════════════════════════════');
        console.log('❌ WARNING: Failed to update payment record to SUCCESS!');
        console.log(`❌ Error Type:     ${storageError.name || 'Unknown'}`);
        console.log(`❌ Error Message:  ${storageError.message || 'No message'}`);
        console.log(`❌ Error Stack:    ${storageError.stack || 'No stack trace'}`);
        console.log('❌ Note: Job succeeded but status update failed - hash can be reused');
        console.log('❌ ═══════════════════════════════════════════════════════════');
        console.log('');
        logger.error('DECODE', 'Failed to update payment record to SUCCESS', storageError);
        // Don't fail the request - job succeeded, just log the error
      }

      const response: DecodeResponse = {
        job_id: jobId,
        status: 'completed',
        result
      };

      logger.info('DECODE', 'Request completed successfully', {
        jobId,
        transactionHash: req.transactionHash
      });

      res.json(response);
    } catch (error: any) {
      logger.error('DECODE', 'Processing failed', error);

      errorMessage = error.message || 'Failed to process request';

      // Update payment record: PENDING → FAIL (allows retry)
      console.log('');
      console.log('💾 ═══════════════════════════════════════════════════════════');
      console.log('💾 UPDATING PAYMENT: PENDING → FAIL');
      console.log(`💾 Job ID:         ${jobId}`);
      console.log(`💾 Payment Hash:   ${paymentHash}`);
      console.log(`💾 Error:          ${errorMessage}`);
      console.log(`💾 Note:           User can retry with same payment hash`);
      console.log('💾 ═══════════════════════════════════════════════════════════');
      console.log('');

      try {
        const failedRecord = {
          wallet: walletAddress,
          amount: paymentAmount,
          url: decodeRequest.url,
          payment_network: process.env.X402_NETWORK || 'base-sepolia',
          datetime: new Date().toISOString(),
          filepath: filepath,
          payment_hash: paymentHash,
          endpoint: endpoint,
          job_id: jobId,
          transaction_success: req.paymentVerified || false,
          job_success: false, // Mark as failed
          job_completed_at: new Date().toISOString(), // Set completion time
          error_message: errorMessage
        };

        console.log('💾 Calling paymentStorage.recordPayment() for FAIL update...');
        await paymentStorage.recordPayment(failedRecord);
        console.log('✅ Payment status successfully updated to FAIL in R2 (retry allowed)!');
        console.log('');
      } catch (storageError: any) {
        console.log('');
        console.log('❌ ═══════════════════════════════════════════════════════════');
        console.log('❌ WARNING: Failed to update payment record to FAIL!');
        console.log(`❌ Error Type:     ${storageError.name || 'Unknown'}`);
        console.log(`❌ Error Message:  ${storageError.message || 'No message'}`);
        console.log(`❌ Error Stack:    ${storageError.stack || 'No stack trace'}`);
        console.log('❌ Note: Job failed and status update also failed - hash can be reused');
        console.log('❌ ═══════════════════════════════════════════════════════════');
        console.log('');
        logger.error('DECODE', 'Failed to update payment record to FAIL', storageError);
        // Don't fail the request again - already failed, just log the error
      }

      res.status(500).json({
        job_id: jobId,
        status: 'failed',
        error: errorMessage
      });
    }
  } catch (error) {
    logger.error('DECODE', 'Request handling error', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'An unexpected error occurred'
    });
  }
});

/**
 * Process X Space download and transcription
 */
async function processSpace(request: DecodeRequest, jobId: string, walletAddress: string, paymentHash: string): Promise<any> {
  logger.info('SPACE', 'Processing X Space', { url: request.url, wallet: walletAddress });

  // Step 1: Download the space
  const downloadPayload = {
    url: request.url,
    transaction_hash: paymentHash
  };

  console.log('[DECODE] Calling space download with payload:', JSON.stringify(downloadPayload, null, 2));

  const downloadResponse = await axios.post(`${BACKEND_URL}/api/download`, downloadPayload, {
    headers: {
      'x-wallet-address': walletAddress
    }
  });

  if (!downloadResponse.data.success) {
    throw new Error(downloadResponse.data.error || 'Failed to download space');
  }

  const audioFileName = downloadResponse.data.file_name;
  logger.info('SPACE', 'Space downloaded', { audioFileName });

  // Step 2: Generate transcript
  const transcriptResponse = await axios.post(`${BACKEND_URL}/api/transcript`, {
    audioFileName
  }, {
    headers: {
      'x-wallet-address': walletAddress
    }
  });

  if (!transcriptResponse.data.success) {
    throw new Error(transcriptResponse.data.error || 'Failed to generate transcript');
  }

  logger.info('SPACE', 'Transcript generated');

  // Step 3: Generate AI summary
  const summaryResponse = await axios.post(`${BACKEND_URL}/api/summarize-transcript`, {
    audioFileName
  }, {
    headers: {
      'x-wallet-address': walletAddress
    }
  });

  if (!summaryResponse.data.success) {
    throw new Error(summaryResponse.data.error || 'Failed to generate summary');
  }

  const summaryData = summaryResponse.data.data;
  logger.info('SPACE', 'AI summary generated');

  // Return unified response
  return {
    space_info: {
      title: summaryData.title || 'X Space Recording',
      creator: summaryData.uploader || 'Unknown',
      duration: summaryData.duration || 0,
      url: request.url
    },
    transcript: summaryData.transcript,
    ai_summary: summaryData.ai_response,
    captionDataUrl: transcriptResponse.data.captionDataUrl,
    ai_summary_metadata: {
      generated_at: new Date().toISOString(),
      model: 'gemini-2.5-flash'
    }
  };
}

/**
 * Process X Video download and transcription
 */
async function processVideo(request: DecodeRequest, jobId: string, walletAddress: string, paymentHash: string): Promise<any> {
  logger.info('VIDEO', 'Processing X Video', { url: request.url, wallet: walletAddress });

  // Step 1: Download the video
  const downloadPayload = {
    url: request.url,
    format: 'audio',
    transaction_hash: paymentHash
  };

  console.log('[DECODE] Calling video download with payload:', JSON.stringify(downloadPayload, null, 2));

  const downloadResponse = await axios.post(`${BACKEND_URL}/api/video/download`, downloadPayload, {
    headers: {
      'x-wallet-address': walletAddress
    }
  });

  if (!downloadResponse.data.success) {
    throw new Error(downloadResponse.data.error || 'Failed to download video');
  }

  const audioFileName = downloadResponse.data.audioFileName;
  logger.info('VIDEO', 'Video downloaded', { audioFileName });

  // Step 2: Generate transcript (uses same endpoint as spaces)
  const transcriptResponse = await axios.post(`${BACKEND_URL}/api/transcript`, {
    audioFileName
  }, {
    headers: {
      'x-wallet-address': walletAddress
    }
  });

  if (!transcriptResponse.data.success) {
    throw new Error(transcriptResponse.data.error || 'Failed to generate transcript');
  }

  logger.info('VIDEO', 'Transcript generated');

  // Step 3: Generate AI summary
  const summaryResponse = await axios.post(`${BACKEND_URL}/api/video/summarize-transcript`, {
    audioFileName
  }, {
    headers: {
      'x-wallet-address': walletAddress
    }
  });

  if (!summaryResponse.data.success) {
    throw new Error(summaryResponse.data.error || 'Failed to generate summary');
  }

  const summaryData = summaryResponse.data.data;
  logger.info('VIDEO', 'AI summary generated');

  // Return unified response
  return {
    video_info: {
      title: summaryData.title || 'X Video',
      uploader: summaryData.uploader || 'Unknown',
      duration: summaryData.duration || 0,
      url: request.url,
      original_url: request.url
    },
    transcript: summaryData.transcript,
    ai_summary: summaryData.ai_response,
    captionDataUrl: transcriptResponse.data.captionDataUrl,
    ai_summary_metadata: {
      generated_at: new Date().toISOString(),
      model: 'gemini-2.5-flash'
    }
  };
}

export default router;
