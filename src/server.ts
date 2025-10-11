/**
 * Heurist Decode x402 Payment Backend Server
 * Main Express server with x402 payment protection
 */

import dotenv from 'dotenv';
import path from 'path';

const result = dotenv.config({ path: path.resolve(process.cwd(), '.env') });
if (result.error) {
  console.error('[ENV] Error loading .env file:', result.error);
} else {
  console.log('[ENV] ✅ .env file loaded successfully');
}

import express from 'express';
import cors from 'cors';
import decodeRouter from './routes/decode';
import paymentRouter from './routes/payment';
import { verifyPayment, bypassPaymentInDev } from './middleware/payment-verification';
import { authenticateAPIRequest } from './middleware/api-auth';
import { validateDecodeRequest, validatePaymentHeaders, rateLimitByWallet } from './middleware/request-validator';
import { logger } from './utils/logger';
import { x402Service } from './services/x402-payment';
import { paymentStorage } from './services/payment-storage';

const app = express();
const PORT = process.env.PORT || 4021;

// Parse allowed origins from environment
const getAllowedOrigins = (): string[] => {
  const originsEnv = process.env.ALLOWED_ORIGINS || 'http://localhost:3000,http://localhost:8855,http://localhost:4021';
  return originsEnv.split(',').map(origin => origin.trim()).filter(Boolean);
};

const allowedOrigins = getAllowedOrigins();

// CORS configuration
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, Postman, curl)
    if (!origin) {
      return callback(null, true);
    }

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      logger.warn('CORS', `Blocked origin: ${origin}`);
      callback(new Error(`Origin ${origin} not allowed by CORS policy`));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Transaction-Hash',
    'X-Wallet-Address',
    'X-Timestamp',
    'X-Signature',
    'X-Payment-Proof',
    'X-Payment-Signature',
    'X-Payment-Timestamp'
  ]
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request logging with response tracking
app.use((req, res, next) => {
  const startTime = Date.now();
  const requestId = `req_${Date.now()}_${Math.random().toString(36).substring(7)}`;

  // Only log decode requests in detail
  if (req.path.includes('/decode')) {
    console.log('');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log(`📍 ${req.method} ${req.originalUrl}`);
    console.log(`👛 Wallet: ${req.headers['x-wallet-address'] || 'none'}`);
    console.log(`💳 TX Hash: ${String(req.headers['x-transaction-hash'] || 'none').substring(0, 20)}...`);
    if (req.body && req.body.url) {
      console.log(`🔗 URL: ${req.body.url}`);
    }
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  }

  logger.info('REQUEST', `${req.method} ${req.originalUrl}`, {
    request_id: requestId,
    wallet: req.headers['x-wallet-address'] || 'none'
  });

  // Log response
  const originalSend = res.send;
  res.send = function(data: any) {
    const duration = Date.now() - startTime;
    const statusEmoji = res.statusCode >= 200 && res.statusCode < 300 ? '✅' :
                        res.statusCode >= 400 && res.statusCode < 500 ? '⚠️' : '❌';

    // Only log decode responses or errors
    if (req.path.includes('/decode') || res.statusCode >= 400) {
      console.log(`${statusEmoji} ${res.statusCode} | ${duration}ms`);

      // Log error details
      if (res.statusCode >= 400) {
        try {
          const responseData = typeof data === 'string' ? JSON.parse(data) : data;
          console.log(`❌ Error: ${responseData.message || responseData.error}`);
        } catch (e) {
          // Skip if not JSON
        }
      }
      console.log('');
    }

    logger.info('RESPONSE', `${req.method} ${req.originalUrl} - ${res.statusCode}`, {
      request_id: requestId,
      duration_ms: duration,
      status: res.statusCode
    });
    return originalSend.call(this, data);
  };

  next();
});

// Health check endpoint (no payment required)
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'heurist-decode-x402',
    version: '1.0.0',
    timestamp: new Date().toISOString()
  });
});

// Payment info endpoint (no payment required)
app.get('/v1/payment-info', (req, res) => {
  const paymentInfo = x402Service.getPaymentInfo();
  res.json({
    service: 'Heurist Decode',
    description: 'Transcribe and summarize X Spaces & Videos',
    payment_required: true,
    ...paymentInfo,
    instructions: [
      `Send ${paymentInfo.amount} ${paymentInfo.currency} to ${paymentInfo.recipient}`,
      `Network: ${paymentInfo.network} (Chain ID: ${paymentInfo.chainId})`,
      'Include transaction hash in X-Transaction-Hash header when calling /v1/decode'
    ]
  });
});

// API info endpoint (no payment required)
app.get('/v1/info', (req, res) => {
  res.json({
    name: 'Heurist Decode API',
    version: '1.0.0',
    description: 'Transcribe and summarize X (Twitter) Spaces & Videos',
    endpoints: {
      '/v1/decode': {
        method: 'POST',
        payment_required: true,
        description: 'Decode X Spaces or Videos',
        request_body: {
          source: 'x_video | x_space | audio_url',
          url: 'https://x.com/...',
          captionFormats: ['json', 'srt', 'vtt'],
          diarize: false,
          redact: 'pii | numbers | pci (optional)',
          webhookUrl: 'https://yourapp.com/hooks (optional)'
        }
      },
      '/v1/payment/initiate': {
        method: 'POST',
        payment_required: false,
        description: 'Log payment initiation (user clicked Pay button)',
        request_body: {
          wallet: '0x...',
          amount: '0.5',
          url: 'https://x.com/...',
          endpoint: 'space | video',
          payment_network: 'base-sepolia'
        }
      },
      '/v1/payment/verify-hash': {
        method: 'POST',
        payment_required: false,
        description: 'Test if a transaction hash is valid (debugging endpoint)',
        request_body: {
          transaction_hash: '0x...',
          wallet: '0x...'
        }
      },
      '/v1/payment/cancel': {
        method: 'POST',
        payment_required: false,
        description: 'Log payment cancellation (user cancelled wallet transaction)',
        request_body: {
          wallet: '0x...',
          job_id: 'hd_...',
          reason: 'User rejected transaction (optional)'
        }
      },
      '/v1/payment-info': {
        method: 'GET',
        payment_required: false,
        description: 'Get payment information'
      },
      '/v1/payment-stats': {
        method: 'GET',
        payment_required: false,
        description: 'Get global payment statistics (read-only)'
      },
      '/v1/test-r2': {
        method: 'GET',
        payment_required: false,
        description: 'Test R2 storage connectivity and configuration'
      },
      '/v1/list-r2-files': {
        method: 'GET',
        payment_required: false,
        description: 'List all payment tracking files stored in R2'
      },
      '/v1/r2-diagnostic': {
        method: 'GET',
        payment_required: false,
        description: 'Comprehensive R2 diagnostic check (configuration, connectivity, stats)'
      },
      '/health': {
        method: 'GET',
        payment_required: false,
        description: 'Health check'
      }
    },
    powered_by: ['Deepgram', 'Gemini 2.5 Flash', 'Cloudflare R2', 'Coinbase x402']
  });
});

// Payment initiation endpoint (no payment required)
// Frontend calls this when user clicks "Pay with AI Summary"
app.post('/v1/payment/initiate', async (req, res) => {
  try {
    const { wallet, amount, url, endpoint, payment_network } = req.body;

    if (!wallet || !url || !endpoint) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Missing required fields: wallet, url, endpoint'
      });
      return;
    }

    if (!paymentStorage.isEnabled()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Payment tracking is not enabled'
      });
      return;
    }

    const result = await paymentStorage.logPaymentInitiation({
      wallet,
      amount: amount || process.env.X402_PRICE || '0.5',
      url,
      endpoint,
      payment_network: payment_network || process.env.X402_NETWORK || 'base-sepolia'
    });

    logger.info('PAYMENT-INIT', `Payment initiated - Job ID: ${result.job_id}, Wallet: ${wallet}`);

    res.json({
      success: true,
      job_id: result.job_id,
      message: 'Payment initiation logged successfully'
    });
  } catch (error: any) {
    logger.error('PAYMENT-INIT', 'Failed to log payment initiation', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to log payment initiation'
    });
  }
});

// Payment verification test endpoint (no payment required)
// Allows testing if a transaction hash is valid without processing a job
app.post('/v1/payment/verify-hash', async (req, res) => {
  try {
    const { transaction_hash, wallet } = req.body;

    if (!transaction_hash || !wallet) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Missing required fields: transaction_hash, wallet'
      });
      return;
    }

    // Check if hash can be reused
    const reuseCheck = await paymentStorage.canReusePaymentHash(wallet, transaction_hash);

    // Verify on blockchain
    const verification = await x402Service.verifyPayment(transaction_hash);

    res.json({
      success: true,
      transaction_hash,
      blockchain_verification: {
        valid: verification.valid,
        error: verification.error
      },
      r2_check: {
        can_reuse: reuseCheck.canReuse,
        reason: reuseCheck.reason,
        existing_job: reuseCheck.existingTransaction ? {
          job_id: reuseCheck.existingTransaction.job_id,
          job_status: reuseCheck.existingTransaction.job_status,
          transaction_status: reuseCheck.existingTransaction.transaction_status,
          completed_at: reuseCheck.existingTransaction.job_completed_at
        } : null
      },
      recommendation: verification.valid && reuseCheck.canReuse
        ? 'This hash can be used for /v1/decode'
        : verification.valid && !reuseCheck.canReuse
        ? 'Hash was already used for a successful job - need new payment'
        : 'Hash is invalid or payment verification failed'
    });
  } catch (error: any) {
    logger.error('VERIFY-HASH', 'Failed to verify hash', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: error.message || 'Failed to verify hash'
    });
  }
});

// Payment cancellation endpoint (no payment required)
// Frontend calls this when user cancels the wallet transaction
app.post('/v1/payment/cancel', async (req, res) => {
  try {
    const { wallet, job_id, reason } = req.body;

    if (!wallet || !job_id) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Missing required fields: wallet, job_id'
      });
      return;
    }

    if (!paymentStorage.isEnabled()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Payment tracking is not enabled'
      });
      return;
    }

    await paymentStorage.logPaymentCancellation({
      wallet,
      job_id,
      reason
    });

    logger.info('PAYMENT-CANCEL', `Payment cancelled - Job ID: ${job_id}, Wallet: ${wallet}`);

    res.json({
      success: true,
      message: 'Payment cancellation logged successfully'
    });
  } catch (error: any) {
    logger.error('PAYMENT-CANCEL', 'Failed to log payment cancellation', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to log payment cancellation'
    });
  }
});

// Payment statistics endpoint (no payment required, read-only)
// SECURITY: This endpoint is READ-ONLY. Payment records are PROTECTED and can NEVER be deleted.
app.get('/v1/payment-stats', async (req, res) => {
  try {
    if (!paymentStorage.isEnabled()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Payment statistics tracking is not enabled'
      });
      return;
    }

    const stats = await paymentStorage.getPaymentStatistics();
    res.json({
      ...stats.globalStats,
      note: 'Payment records are permanently stored and protected from deletion'
    });
  } catch (error) {
    logger.error('STATS', 'Failed to retrieve payment statistics', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to retrieve payment statistics'
    });
  }
});

// R2 Connection Test endpoint (no payment required)
// Tests R2 storage connectivity and configuration
app.get('/v1/test-r2', async (req, res) => {
  try {
    const result = await paymentStorage.testConnection();

    if (result.success) {
      res.json({
        status: 'success',
        ...result
      });
    } else {
      res.status(503).json({
        status: 'failed',
        ...result
      });
    }
  } catch (error: any) {
    logger.error('R2-TEST', 'R2 connection test error', error);
    res.status(500).json({
      status: 'error',
      message: error.message || 'Unknown error during R2 connection test'
    });
  }
});

// R2 Files List endpoint (no payment required)
// Lists all files in the payment-stats folder
app.get('/v1/list-r2-files', async (req, res) => {
  try {
    if (!paymentStorage.isEnabled()) {
      res.status(503).json({
        status: 'disabled',
        message: 'R2 storage is not enabled',
        files: [],
        count: 0
      });
      return;
    }

    const result = await paymentStorage.listR2Files();

    res.json({
      status: 'success',
      bucket: process.env.R2_BUCKET,
      folder: 'payment-stats/',
      ...result,
      note: 'These are the payment tracking files stored in R2'
    });
  } catch (error: any) {
    logger.error('R2-LIST', 'Failed to list R2 files', error);
    res.status(500).json({
      status: 'error',
      message: error.message || 'Failed to list R2 files'
    });
  }
});

// Payment API routes (no payment required)
// These endpoints handle payment status checking and updates
app.use('/api/payment', paymentRouter);

// R2 Diagnostic endpoint (no payment required)
// Comprehensive diagnostic for R2 configuration and health
app.get('/v1/r2-diagnostic', async (req, res) => {
  console.log('');
  console.log('🔍 ═══════════════════════════════════════════════════════════');
  console.log('🔍 R2 DIAGNOSTIC CHECK STARTED');
  console.log('🔍 ═══════════════════════════════════════════════════════════');
  console.log('');

  const diagnostic: any = {
    timestamp: new Date().toISOString(),
    r2_enabled: paymentStorage.isEnabled(),
    environment_variables: {
      R2_ENDPOINT: process.env.R2_ENDPOINT ? '✅ Set' : '❌ Missing',
      R2_BUCKET: process.env.R2_BUCKET ? '✅ Set' : '❌ Missing',
      R2_ACCESS_KEY: process.env.R2_ACCESS_KEY ? '✅ Set' : '❌ Missing',
      R2_SECRET_KEY: process.env.R2_SECRET_KEY ? '✅ Set' : '❌ Missing',
    },
    configuration: {
      endpoint: process.env.R2_ENDPOINT || 'NOT SET',
      bucket: process.env.R2_BUCKET || 'NOT SET',
      access_key_length: process.env.R2_ACCESS_KEY?.length || 0,
      secret_key_length: process.env.R2_SECRET_KEY?.length || 0
    }
  };

  console.log('🔍 Environment Variables:');
  Object.entries(diagnostic.environment_variables).forEach(([key, value]) => {
    console.log(`   ${key}: ${value}`);
  });
  console.log('');

  // Test connection if enabled
  if (paymentStorage.isEnabled()) {
    try {
      console.log('🔍 Testing R2 connection...');
      const connectionTest = await paymentStorage.testConnection();
      diagnostic.connection_test = connectionTest;

      if (connectionTest.success) {
        console.log('✅ R2 connection test: SUCCESS');
      } else {
        console.log('❌ R2 connection test: FAILED');
        console.log(`   Error: ${connectionTest.message}`);
        if (connectionTest.details) {
          console.log(`   Details:`, connectionTest.details);
        }
      }
      console.log('');

      // Try to list files
      console.log('🔍 Listing R2 files...');
      const filesList = await paymentStorage.listR2Files();
      diagnostic.files_list = filesList;
      console.log(`✅ Found ${filesList.count} files in R2`);
      console.log('');

      // Get payment statistics
      console.log('🔍 Fetching payment statistics...');
      const stats = await paymentStorage.getPaymentStatistics();
      diagnostic.payment_stats = stats.globalStats;
      console.log(`✅ Payment attempts tracked: ${stats.globalStats.payment_attempts}`);
      console.log(`✅ Successful transactions: ${stats.globalStats.successful_transactions}`);
      console.log(`✅ Successful jobs: ${stats.globalStats.successful_jobs}`);
      console.log('');

    } catch (error: any) {
      diagnostic.test_error = {
        message: error.message,
        name: error.name,
        stack: error.stack
      };
      console.log('❌ Error during diagnostic tests:');
      console.log(`   ${error.message}`);
      console.log('');
    }
  } else {
    diagnostic.error = 'R2 Storage is not enabled. Check environment variables.';
    diagnostic.missing_vars = [];

    if (!process.env.R2_ENDPOINT) diagnostic.missing_vars.push('R2_ENDPOINT');
    if (!process.env.R2_BUCKET) diagnostic.missing_vars.push('R2_BUCKET');
    if (!process.env.R2_ACCESS_KEY) diagnostic.missing_vars.push('R2_ACCESS_KEY');
    if (!process.env.R2_SECRET_KEY) diagnostic.missing_vars.push('R2_SECRET_KEY');

    console.log('❌ R2 Storage is DISABLED');
    console.log('   Missing environment variables:');
    diagnostic.missing_vars.forEach((varName: string) => {
      console.log(`   - ${varName}`);
    });
    console.log('');
  }

  console.log('🔍 ═══════════════════════════════════════════════════════════');
  console.log('🔍 R2 DIAGNOSTIC CHECK COMPLETED');
  console.log('🔍 ═══════════════════════════════════════════════════════════');
  console.log('');

  res.json({
    status: diagnostic.r2_enabled ? 'enabled' : 'disabled',
    ...diagnostic,
    recommendations: diagnostic.r2_enabled
      ? ['R2 is properly configured', 'All payment tracking will be saved']
      : [
          'Configure R2 environment variables in .env file',
          'Required: R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY, R2_SECRET_KEY',
          'Payment tracking is currently disabled'
        ]
  });
});

// Protected API routes - require authentication and payment
app.use(
  '/v1',
  rateLimitByWallet,        // Rate limiting per wallet
  validatePaymentHeaders,   // Validate wallet address and transaction hash format
  authenticateAPIRequest,   // Verify API signature from frontend
  bypassPaymentInDev,       // Only active in development mode with BYPASS_PAYMENT=true
  verifyPayment,            // Verify x402 payment on blockchain
  decodeRouter              // Contains validateDecodeRequest for /decode route
);

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Endpoint ${req.method} ${req.path} does not exist`,
    available_endpoints: ['/v1/decode', '/v1/payment-info', '/v1/info', '/health']
  });
});

// Error handler
app.use((error: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  logger.error('SERVER', 'Unhandled error', error);
  res.status(500).json({
    error: 'Internal Server Error',
    message: 'An unexpected error occurred'
  });
});

// Start server
app.listen(PORT, () => {
  logger.info('SERVER', `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  logger.info('SERVER', `🚀 Heurist Decode x402 Payment Backend Started`);
  logger.info('SERVER', `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  logger.info('SERVER', `📡 Listening on: http://localhost:${PORT}`);
  logger.info('SERVER', `🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
  logger.info('SERVER', `💳 Payment Network: ${process.env.X402_NETWORK || 'base-sepolia'}`);
  logger.info('SERVER', `💰 Payment Amount: ${process.env.X402_PRICE || '0.5'} USDC`);
  logger.info('SERVER', `📮 Recipient: ${process.env.PAY_TO_ADDRESS}`);
  logger.info('SERVER', `🔗 Backend Connected: ${process.env.NEXT_BACKEND_URL || 'http://localhost:8855'}`);
  logger.info('SERVER', `🌐 CORS Allowed Origins:`);
  allowedOrigins.forEach(origin => {
    logger.info('SERVER', `   ✓ ${origin}`);
  });

  if (process.env.NODE_ENV === 'development' && process.env.BYPASS_PAYMENT === 'true') {
    logger.warn('SERVER', '⚠️  PAYMENT BYPASS IS ENABLED - FOR DEVELOPMENT ONLY!');
  }

  // R2 Storage Status
  logger.info('SERVER', `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  if (paymentStorage.isEnabled()) {
    logger.info('SERVER', `💾 R2 Storage: ENABLED`);
    logger.info('SERVER', `   Bucket: ${process.env.R2_BUCKET}`);
    logger.info('SERVER', `   Endpoint: ${process.env.R2_ENDPOINT}`);
    logger.info('SERVER', `   📊 Test endpoint: http://localhost:${PORT}/v1/test-r2`);
  } else {
    logger.warn('SERVER', `⚠️  R2 Storage: DISABLED`);
    logger.warn('SERVER', `   Payment tracking will not be saved`);
    logger.warn('SERVER', `   Configure R2 credentials in .env to enable`);
  }

  logger.info('SERVER', `📚 API docs: http://localhost:${PORT}/v1/info`);
  logger.info('SERVER', `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SERVER', 'SIGTERM received, shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SERVER', 'SIGINT received, shutting down gracefully');
  process.exit(0);
});
