import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { logger } from '../utils/logger';

interface PaymentRecord {
  wallet: string;
  amount: string;
  url: string;
  payment_network: string;
  datetime: string;
  filepath: string;
  payment_hash: string;
  endpoint: 'space' | 'video';
  job_id: string;
  transaction_success: boolean; // Whether payment was verified
  job_success: boolean; // Whether the job completed successfully
  job_completed_at?: string;
  error_message?: string | null;
}

// Updated global stats structure as requested
interface GlobalStats {
  payment_cancellations: number;
  payment_attempts: number;
  successful_transactions: number;
  failed_transactions: number;
  successful_jobs: number;
  failed_jobs: number;
  total_amount_recieved: number; // Note: typo kept as requested
  updatedAt: string;
}

// Updated wallet transaction structure to match requirements
interface WalletTransaction {
  payment_hash: string;
  amount: string;
  datetime: string;
  job_id: string;
  transaction_status: 'success' | 'failed' | 'cancelled';
  job_status: 'success' | 'failed' | 'processing';
  url: string;
  endpoint: 'space' | 'video';
  payment_network: string;
  filepath: string;
  error_message?: string | null;
  job_completed_at?: string;
}

// Updated wallet stats structure to match requirements
interface WalletPayments {
  wallet: string;
  total_transactions: number;
  total_amount: number;
  successful_transactions: number;
  failed_transactions: number;
  last_transaction_date: string;
  transactions: WalletTransaction[];
}

export class PaymentStorageService {
  private s3Client?: S3Client;
  private bucket: string = '';
  private statsFolder: string = 'payment-stats/';
  private globalStatsKey: string = 'payment-stats/global-stats.json';
  private initialized: boolean = false;
  private initError?: Error;

  // Security: These files are PROTECTED and should NEVER be deleted
  private readonly PROTECTED_FILES = {
    globalStats: 'payment-stats/global-stats.json',
    statsFolder: 'payment-stats/'
  };

  constructor() {
  }

  private getClient(): S3Client {
    if (!this.initialized) {
      this.initializeClient();
    }

    if (this.initError) {
      throw this.initError;
    }

    if (!this.s3Client) {
      throw new Error('S3 client not initialized');
    }

    return this.s3Client;
  }

  private initializeClient(): void {
    if (this.initialized) {
      return;
    }

    this.initialized = true;
    this.bucket = process.env.R2_BUCKET || '';

    logger.debug('STORAGE', 'Initializing R2 storage', {
      R2_ENDPOINT: process.env.R2_ENDPOINT ? 'SET' : 'NOT SET',
      R2_BUCKET: process.env.R2_BUCKET ? 'SET' : 'NOT SET',
      R2_ACCESS_KEY: process.env.R2_ACCESS_KEY ? 'SET' : 'NOT SET',
      R2_SECRET_KEY: process.env.R2_SECRET_KEY ? 'SET' : 'NOT SET'
    });

    if (
      !process.env.R2_ENDPOINT ||
      !process.env.R2_BUCKET ||
      !process.env.R2_ACCESS_KEY ||
      !process.env.R2_SECRET_KEY
    ) {
      this.initError = new Error('R2 credentials not provided - payment tracking disabled');
      logger.warn('STORAGE', '⚠️  R2 credentials not provided - payment tracking disabled');
      return;
    }

    try {
      this.s3Client = new S3Client({
        region: 'auto',
        endpoint: process.env.R2_ENDPOINT,
        credentials: {
          accessKeyId: process.env.R2_ACCESS_KEY,
          secretAccessKey: process.env.R2_SECRET_KEY,
        },
      });
      logger.info('STORAGE', '✅ R2 payment storage initialized');
    } catch (error: any) {
      this.initError = error;
      logger.error('STORAGE', '❌ Failed to initialize R2 client', error);
    }
  }

  isEnabled(): boolean {
    if (!this.initialized) {
      this.initializeClient();
    }
    return !this.initError && !!this.s3Client;
  }

  /**
   * Test R2 connection by attempting to read/write a test file
   */
  async testConnection(): Promise<{ success: boolean; message: string; details?: any }> {
    try {
      if (!this.isEnabled()) {
        return {
          success: false,
          message: this.initError?.message || 'R2 client not initialized',
          details: {
            R2_ENDPOINT: process.env.R2_ENDPOINT ? 'SET' : 'NOT SET',
            R2_BUCKET: process.env.R2_BUCKET ? 'SET' : 'NOT SET',
            R2_ACCESS_KEY: process.env.R2_ACCESS_KEY ? 'SET (hidden)' : 'NOT SET',
            R2_SECRET_KEY: process.env.R2_SECRET_KEY ? 'SET (hidden)' : 'NOT SET'
          }
        };
      }

      const client = this.getClient();
      const testKey = 'payment-stats/.connection-test.json';
      const testData = {
        test: true,
        timestamp: new Date().toISOString(),
        message: 'R2 connection test successful'
      };

      // Try to write a test file
      const putCommand = new PutObjectCommand({
        Bucket: this.bucket,
        Key: testKey,
        Body: JSON.stringify(testData, null, 2),
        ContentType: 'application/json',
      });

      await client.send(putCommand);

      // Try to read the test file back
      const getCommand = new GetObjectCommand({
        Bucket: this.bucket,
        Key: testKey,
      });

      const response = await client.send(getCommand);
      const bodyString = await response.Body?.transformToString();

      return {
        success: true,
        message: 'R2 connection is working properly',
        details: {
          bucket: this.bucket,
          endpoint: process.env.R2_ENDPOINT,
          testFileKey: testKey,
          testDataWritten: testData,
          testDataRead: bodyString ? JSON.parse(bodyString) : null
        }
      };
    } catch (error: any) {
      logger.error('STORAGE', '❌ R2 connection test failed', error);
      return {
        success: false,
        message: `R2 connection failed: ${error.message}`,
        details: {
          error: error.message,
          code: error.Code || error.code,
          bucket: this.bucket,
          endpoint: process.env.R2_ENDPOINT
        }
      };
    }
  }

  async recordPayment(record: PaymentRecord): Promise<void> {
    if (!this.isEnabled()) {
      logger.warn('STORAGE', '⚠️  Storage not enabled - skipping record');
      return;
    }

    console.log('');
    console.log('💾 Recording payment to R2...');
    console.log(`   Job ID: ${record.job_id}`);
    console.log(`   Wallet: ${record.wallet.substring(0, 10)}...`);
    console.log(`   Amount: $${record.amount}`);
    console.log(`   Transaction: ${record.transaction_success ? '✅ Success' : '❌ Failed'}`);
    console.log(`   Job: ${record.job_success ? '✅ Success' : '❌ Failed'}${record.error_message ? ` - ${record.error_message}` : ''}`);

    logger.info('STORAGE', `📝 Recording payment - Job ID: ${record.job_id}, Wallet: ${record.wallet}, Amount: ${record.amount}, Endpoint: ${record.endpoint}, TX Success: ${record.transaction_success}, Job Success: ${record.job_success}`);

    try {
      await this.updateGlobalStats(record);
      await this.updateWalletPayments(record);

      console.log('💾 ✅ Payment recorded to R2');
      console.log('');

      logger.info('STORAGE', `✅ Payment recorded successfully - Job ID: ${record.job_id}, Hash: ${record.payment_hash}, TX: ${record.transaction_success}, Job: ${record.job_success}`);
    } catch (error) {
      console.log('💾 ❌ Failed to record payment to R2');
      console.log('');

      logger.error('STORAGE', '❌ Failed to record payment', error);
      throw error;
    }
  }

  private async getGlobalStats(): Promise<GlobalStats> {
    try {
      const client = this.getClient();
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.globalStatsKey,
      });

      const response = await client.send(command);

      if (!response.Body) {
        return this.createEmptyGlobalStats();
      }

      const bodyString = await response.Body.transformToString();
      const data = JSON.parse(bodyString);

      // Migrate old format to new format
      if (!data.hasOwnProperty('payment_cancellations') || !data.hasOwnProperty('total_amount_recieved')) {
        logger.info('STORAGE', 'Migrating global stats to new format');
        return {
          payment_cancellations: data.payment_cancellations || 0,
          payment_attempts: data.payment_attempts || data.total_payment_attempts || (data.total_transactions || 0),
          successful_transactions: data.successful_transactions || data.total_successful_transactions || (data.success || 0),
          failed_transactions: data.failed_transactions || data.total_failed_transactions || (data.failed || 0),
          successful_jobs: data.successful_jobs || data.total_successful_jobs || (data.total_jobs || data.success || 0),
          failed_jobs: data.failed_jobs || data.total_failed_jobs || 0,
          total_amount_recieved: data.total_amount_recieved || data.amount_collected || data.total_amount_collected || (data.total_amount || 0),
          updatedAt: data.updatedAt || new Date().toISOString()
        };
      }

      return data;
    } catch (error: any) {
      if (error.name === 'NoSuchKey' || error.Code === 'NoSuchKey') {
        logger.info('STORAGE', 'Global stats not found - creating new');
        return this.createEmptyGlobalStats();
      }

      logger.error('STORAGE', 'Failed to get global stats', error);
      return this.createEmptyGlobalStats();
    }
  }

  private createEmptyGlobalStats(): GlobalStats {
    return {
      payment_cancellations: 0,
      payment_attempts: 0,
      successful_transactions: 0,
      failed_transactions: 0,
      successful_jobs: 0,
      failed_jobs: 0,
      total_amount_recieved: 0,
      updatedAt: new Date().toISOString()
    };
  }

  private async updateGlobalStats(record: PaymentRecord): Promise<void> {
    try {
      const client = this.getClient();
      const stats = await this.getGlobalStats();

      // Every record is a payment attempt (only count when payment hash exists)
      if (record.payment_hash) {
        stats.payment_attempts += 1;
      }

      // Track transaction success/failure
      if (record.transaction_success) {
        stats.successful_transactions += 1;
        const amountNum = parseFloat(record.amount) || 0;
        stats.total_amount_recieved += amountNum;
      } else if (record.payment_hash) {
        // Only count failed transactions that have a payment hash
        stats.failed_transactions += 1;
      }

      // Track job success/failure (even if payment succeeded)
      if (record.job_completed_at) {
        if (record.job_success) {
          stats.successful_jobs += 1;
        } else {
          stats.failed_jobs += 1;
        }
      }

      stats.updatedAt = record.datetime;

      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.globalStatsKey,
        Body: JSON.stringify(stats, null, 2),
        ContentType: 'application/json',
      });

      await client.send(command);
      logger.info('STORAGE', `✅ Global stats updated - Attempts: ${stats.payment_attempts}, TX Success: ${stats.successful_transactions}, TX Failed: ${stats.failed_transactions}, Jobs Success: ${stats.successful_jobs}, Jobs Failed: ${stats.failed_jobs}, Amount: $${stats.total_amount_recieved.toFixed(2)}`);
    } catch (error) {
      logger.error('STORAGE', '❌ Failed to update global stats', error);
      throw error;
    }
  }

  private async getWalletPayments(walletAddress: string): Promise<WalletPayments> {
    try {
      const client = this.getClient();
      const key = `${this.statsFolder}${walletAddress}.json`;
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });

      const response = await client.send(command);

      if (!response.Body) {
        return this.createEmptyWalletPayments(walletAddress);
      }

      const bodyString = await response.Body.transformToString();
      const data = JSON.parse(bodyString);

      // Migrate old transaction format to new format if needed
      if (data.transactions && data.transactions.length > 0) {
        // Map old format to new format
        data.transactions = data.transactions.map((t: any) => {
          // Map old transaction_status values
          let txStatus = t.transaction_status;
          if (txStatus === 'initiated' || txStatus === 'pending') txStatus = 'cancelled';
          if (txStatus === 'fail') txStatus = 'failed';

          // Map old job_status values
          let jobStatus = t.job_status;
          if (jobStatus === 'pending' || jobStatus === 'not_started') jobStatus = 'processing';
          if (jobStatus === 'fail') jobStatus = 'failed';

          return {
            payment_hash: t.payment_hash || '',
            amount: t.amount || '0',
            datetime: t.datetime || new Date().toISOString(),
            job_id: t.job_id || 'unknown',
            transaction_status: txStatus || 'failed',
            job_status: jobStatus || 'processing',
            url: t.url || '',
            endpoint: t.endpoint || 'video',
            payment_network: t.payment_network || 'base-sepolia',
            filepath: t.filepath || '',
            error_message: t.error_message || null,
            job_completed_at: t.job_completed_at || undefined
          };
        });
      }

      // Migrate old wallet summary format if needed
      if (!data.hasOwnProperty('total_transactions')) {
        logger.info('STORAGE', `Migrating wallet summary format for ${walletAddress}`);
        data.total_transactions = data.transactions?.length || 0;
        data.total_amount = (data.transactions || [])
          .filter((t: any) => t.transaction_status === 'success')
          .reduce((sum: number, t: any) => sum + (parseFloat(t.amount) || 0), 0);
        data.successful_transactions = (data.transactions || []).filter(
          (t: any) => t.transaction_status === 'success'
        ).length;
        data.failed_transactions = (data.transactions || []).filter(
          (t: any) => t.transaction_status === 'fail'
        ).length;
        data.last_transaction_date = data.transactions?.length > 0
          ? data.transactions[data.transactions.length - 1].datetime
          : '';
      }

      return data;
    } catch (error: any) {
      if (error.name === 'NoSuchKey' || error.Code === 'NoSuchKey') {
        logger.info('STORAGE', `Wallet payments not found - creating new for ${walletAddress}`);
        return this.createEmptyWalletPayments(walletAddress);
      }

      logger.error('STORAGE', 'Failed to get wallet payments', error);
      return this.createEmptyWalletPayments(walletAddress);
    }
  }

  private createEmptyWalletPayments(walletAddress: string): WalletPayments {
    return {
      wallet: walletAddress,
      total_transactions: 0,
      total_amount: 0,
      successful_transactions: 0,
      failed_transactions: 0,
      last_transaction_date: '',
      transactions: []
    };
  }

  private async updateWalletPayments(record: PaymentRecord): Promise<void> {
    try {
      const client = this.getClient();
      const walletPayments = await this.getWalletPayments(record.wallet);

      const existingTx = walletPayments.transactions.find(
        t => t.payment_hash === record.payment_hash
      );

      if (existingTx) {
        // Update existing transaction instead of skipping
        logger.info('STORAGE', `🔄 Updating existing payment record for wallet ${record.wallet} - Hash: ${record.payment_hash}`);

        // Update the existing transaction with new status
        existingTx.job_status = record.job_success ? 'success' : (record.job_completed_at ? 'failed' : 'processing');
        existingTx.job_completed_at = record.job_completed_at;
        existingTx.error_message = record.error_message;
        existingTx.filepath = record.filepath || existingTx.filepath;

        // If transaction status changed, update it too
        if (record.transaction_success) {
          existingTx.transaction_status = 'success';
        }
      } else {
        // Create new transaction if doesn't exist
        const transaction: WalletTransaction = {
          payment_hash: record.payment_hash,
          amount: record.amount,
          datetime: record.datetime,
          job_id: record.job_id,
          transaction_status: record.transaction_success ? 'success' : 'failed',
          job_status: record.job_success ? 'success' : (record.job_completed_at ? 'failed' : 'processing'),
          url: record.url,
          endpoint: record.endpoint,
          payment_network: record.payment_network,
          filepath: record.filepath,
          job_completed_at: record.job_completed_at,
          error_message: record.error_message
        };

        walletPayments.transactions.push(transaction);
      }


      // Update wallet summary stats
      walletPayments.total_transactions = walletPayments.transactions.length;
      walletPayments.total_amount = walletPayments.transactions
        .filter(t => t.transaction_status === 'success')
        .reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);
      walletPayments.successful_transactions = walletPayments.transactions.filter(
        t => t.transaction_status === 'success'
      ).length;
      walletPayments.failed_transactions = walletPayments.transactions.filter(
        t => t.transaction_status === 'fail'
      ).length;
      walletPayments.last_transaction_date = record.datetime;

      const key = `${this.statsFolder}${record.wallet}.json`;
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: JSON.stringify(walletPayments, null, 2),
        ContentType: 'application/json',
      });

      await client.send(command);
      logger.info('STORAGE', `✅ Wallet payments updated - ${record.wallet} - Total: ${walletPayments.total_transactions}, Success: ${walletPayments.successful_transactions}, Amount: $${walletPayments.total_amount.toFixed(2)}`);
    } catch (error) {
      logger.error('STORAGE', '❌ Failed to update wallet payments', error);
      throw error;
    }
  }

  /**
   * SECURITY: Prevents deletion of payment records
   * These files are permanently protected and cannot be deleted
   *
   * @param key - The R2 object key to check
   * @returns true if the file is protected, false otherwise
   */
  isProtectedFile(key: string): boolean {
    // Protect global stats file
    if (key === this.PROTECTED_FILES.globalStats) {
      return true;
    }

    // Protect all wallet transaction files in the payment-stats folder
    if (key.startsWith(this.PROTECTED_FILES.statsFolder)) {
      return true;
    }

    return false;
  }

  /**
   * SECURITY: Prevents any deletion attempts on payment records
   * This method should be called before any delete operation
   *
   * @throws Error if attempting to delete a protected file
   */
  private preventDeletion(key: string): void {
    if (this.isProtectedFile(key)) {
      const error = new Error(`SECURITY VIOLATION: Cannot delete protected payment record: ${key}`);
      logger.error('STORAGE', '🚨 SECURITY: Attempted deletion of protected payment file blocked', {
        key,
        timestamp: new Date().toISOString()
      });
      throw error;
    }
  }

  /**
   * Log payment initiation (before user confirms wallet transaction)
   * Note: No longer tracks in wallet transactions to avoid polluting the transaction history
   * Only returns a job ID for reference
   */
  async logPaymentInitiation(params: {
    wallet: string;
    amount: string;
    url: string;
    endpoint: 'space' | 'video';
    payment_network: string;
  }): Promise<{ job_id: string }> {
    const job_id = `hd_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    logger.info('STORAGE', `📋 Payment initiation - Job ID: ${job_id}, Wallet: ${params.wallet}, Amount: ${params.amount}`);

    // Don't store initiations in wallet transactions to keep history clean
    // Only actual payments with transaction hashes should be stored

    return { job_id };
  }

  /**
   * Log payment cancellation (user cancelled wallet transaction)
   */
  async logPaymentCancellation(params: {
    wallet: string;
    job_id: string;
    reason?: string;
  }): Promise<void> {
    if (!this.isEnabled()) {
      logger.warn('STORAGE', 'Storage not enabled - skipping cancellation log');
      return;
    }

    try {
      const client = this.getClient();
      const walletPayments = await this.getWalletPayments(params.wallet);

      const transaction = walletPayments.transactions.find(t => t.job_id === params.job_id);

      if (transaction) {
        transaction.transaction_status = 'cancelled';
        transaction.job_completed_at = new Date().toISOString();
        transaction.error_message = params.reason || 'User cancelled payment';

        // Update wallet JSON
        const key = `${this.statsFolder}${params.wallet}.json`;
        await client.send(new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: JSON.stringify(walletPayments, null, 2),
          ContentType: 'application/json',
        }));

        // Update global stats for cancellations
        const stats = await this.getGlobalStats();
        stats.payment_cancellations += 1;
        stats.updatedAt = new Date().toISOString();

        await client.send(new PutObjectCommand({
          Bucket: this.bucket,
          Key: this.globalStatsKey,
          Body: JSON.stringify(stats, null, 2),
          ContentType: 'application/json',
        }));

        logger.info('STORAGE', `❌ Payment cancellation logged - Job ID: ${params.job_id}, Wallet: ${params.wallet}`);
      } else {
        logger.warn('STORAGE', `Cannot cancel - transaction not found - Job ID: ${params.job_id}`);
      }
    } catch (error) {
      logger.error('STORAGE', 'Failed to log payment cancellation', error);
    }
  }

  /**
   * Check if a payment hash has been used and get its status
   * Returns null if hash doesn't exist, otherwise returns the transaction
   */
  async getPaymentByHash(walletAddress: string, paymentHash: string): Promise<WalletTransaction | null> {
    if (!this.isEnabled()) {
      logger.warn('STORAGE', 'Storage not enabled - cannot check payment hash');
      return null;
    }

    try {
      const walletPayments = await this.getWalletPayments(walletAddress);
      const transaction = walletPayments.transactions.find(
        t => t.payment_hash === paymentHash
      );

      return transaction || null;
    } catch (error) {
      logger.error('STORAGE', 'Failed to get payment by hash', error);
      return null;
    }
  }

  /**
   * Check if a payment hash can be reused
   * Returns true if hash can be used (doesn't exist or job failed)
   * Returns false if hash was already used successfully
   */
  async canReusePaymentHash(walletAddress: string, paymentHash: string): Promise<{
    canReuse: boolean;
    reason?: string;
    existingTransaction?: WalletTransaction;
  }> {
    const transaction = await this.getPaymentByHash(walletAddress, paymentHash);

    if (!transaction) {
      // Hash doesn't exist - can use
      return { canReuse: true };
    }

    if (transaction.job_status === 'success') {
      // Job already completed successfully - cannot reuse
      return {
        canReuse: false,
        reason: 'This payment has already been used for a successful job',
        existingTransaction: transaction
      };
    }

    // Job failed or processing - can retry
    return {
      canReuse: true,
      reason: `Previous job status: ${transaction.job_status}. Retrying is allowed.`,
      existingTransaction: transaction
    };
  }

  /**
   * SECURITY: Read-only access to payment statistics
   * No deletion or modification allowed except through recordPayment()
   */
  async getPaymentStatistics(): Promise<{ globalStats: GlobalStats }> {
    if (!this.isEnabled()) {
      throw new Error('Storage not enabled');
    }

    const stats = await this.getGlobalStats();
    return {
      globalStats: stats
    };
  }

  /**
   * List all files in the payment-stats folder
   * Useful for debugging and verifying R2 storage
   */
  async listR2Files(): Promise<{ files: string[]; count: number }> {
    if (!this.isEnabled()) {
      throw new Error('Storage not enabled');
    }

    try {
      const client = this.getClient();
      const command = new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: this.statsFolder,
      });

      const response = await client.send(command);
      const files = response.Contents?.map(item => item.Key || '') || [];

      logger.info('STORAGE', `📂 Listed ${files.length} files in R2`, {
        bucket: this.bucket,
        prefix: this.statsFolder,
        fileCount: files.length
      });

      return {
        files: files.filter(f => f.length > 0),
        count: files.length
      };
    } catch (error) {
      logger.error('STORAGE', '❌ Failed to list R2 files', error);
      throw error;
    }
  }
}

export const paymentStorage = new PaymentStorageService();
