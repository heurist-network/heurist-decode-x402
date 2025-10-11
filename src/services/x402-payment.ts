/**
 * x402 Payment Service using Coinbase CDP
 * Handles payment verification and x402 HTTP responses
 */

import { Coinbase, Wallet } from '@coinbase/coinbase-sdk';
import { ethers } from 'ethers';
import { PaymentInfo, X402Headers, PaymentVerification } from '../types';
import { logger } from '../utils/logger';

export class X402PaymentService {
  private paymentAmount: string = '';
  private paymentRecipient: string = '';
  private network: string = '';
  private chainId: number = 84532;
  private coinbase?: Coinbase;
  private initialized: boolean = false;

  constructor() {
  }

  private initialize(): void {
    if (this.initialized) {
      return;
    }

    this.initialized = true;
    this.paymentAmount = process.env.X402_PRICE || '0.5';
    this.paymentRecipient = process.env.PAY_TO_ADDRESS || '';
    this.network = process.env.X402_NETWORK || 'base-sepolia';

    if (process.env.X402_CHAIN_ID) {
      this.chainId = parseInt(process.env.X402_CHAIN_ID, 10);
    } else {
      const chainMap: Record<string, number> = {
        'base': 8453,
        'base-sepolia': 84532
      };
      this.chainId = chainMap[this.network] || 84532;
    }

    if (process.env.CDP_API_KEY_ID && process.env.CDP_API_KEY_SECRET) {
      try {
        Coinbase.configure({
          apiKeyName: process.env.CDP_API_KEY_ID,
          privateKey: process.env.CDP_API_KEY_SECRET.replace(/\\n/g, '\n')
        });
        logger.info('X402', 'Coinbase CDP SDK initialized');
      } catch (error) {
        logger.error('X402', 'Failed to initialize Coinbase CDP SDK', error);
      }
    } else {
      logger.debug('X402', 'CDP credentials not provided - using fallback verification');
    }
  }

  getPaymentInfo(): PaymentInfo {
    this.initialize();
    return {
      amount: this.paymentAmount,
      currency: 'USDC',
      recipient: this.paymentRecipient,
      network: this.network,
      chainId: this.chainId
    };
  }

  getX402Headers(): X402Headers {
    this.initialize();
    const info = this.getPaymentInfo();
    return {
      'X-Require-Payment': 'true',
      'X-Payment-Amount': info.amount,
      'X-Payment-Currency': info.currency,
      'X-Payment-Recipient': info.recipient,
      'X-Payment-Network': info.network,
      'X-Payment-Chain-Id': info.chainId.toString()
    };
  }

  async verifyPayment(transactionHash: string): Promise<PaymentVerification> {
    this.initialize();
    try {
      logger.payment('Verifying payment transaction', { transactionHash });

      // Basic validation
      if (!transactionHash || !transactionHash.startsWith('0x')) {
        return {
          valid: false,
          error: 'Invalid transaction hash format'
        };
      }

      // For base-sepolia, we can use a simple provider check
      // In production, you'd want more robust verification
      const provider = this.getProvider();

      try {
        const tx = await provider.getTransaction(transactionHash);

        if (!tx) {
          return {
            valid: false,
            error: 'Transaction not found'
          };
        }

        // Wait for transaction confirmation with polling (up to 60 seconds)
        logger.info('PAYMENT', 'Waiting for transaction confirmation...', { transactionHash });

        let receipt = await provider.getTransactionReceipt(transactionHash);

        if (!receipt) {
          // Transaction is pending - poll for confirmation
          logger.info('PAYMENT', 'Transaction pending - polling for confirmation (max 60s)');

          const maxAttempts = 30; // 30 attempts * 2 seconds = 60 seconds max
          let attempts = 0;

          while (!receipt && attempts < maxAttempts) {
            attempts++;
            logger.debug('PAYMENT', `Polling attempt ${attempts}/${maxAttempts}`);

            // Wait 2 seconds before checking again
            await new Promise(resolve => setTimeout(resolve, 2000));

            receipt = await provider.getTransactionReceipt(transactionHash);
          }

          if (!receipt) {
            logger.warn('PAYMENT', 'Transaction confirmation timeout - please retry in a moment', { transactionHash });
            return {
              valid: false,
              error: 'Transaction is still pending. Please wait a moment and try again.'
            };
          }

          logger.info('PAYMENT', `Transaction confirmed after ${attempts} attempts (${attempts * 2}s)`);
        }

        if (receipt.status !== 1) {
          return {
            valid: false,
            error: 'Transaction failed'
          };
        }

        // For USDC/ERC-20 transfers, we need to check the Transfer event in logs
        // The USDC Transfer event signature: Transfer(address indexed from, address indexed to, uint256 value)
        const transferEventSignature = ethers.id('Transfer(address,address,uint256)');

        // Find the Transfer event in logs
        const transferLog = receipt.logs.find(log => log.topics[0] === transferEventSignature);

        if (!transferLog || transferLog.topics.length < 3) {
          // If no Transfer event found, check if it's a direct ETH transfer
          if (tx.to?.toLowerCase() !== this.paymentRecipient.toLowerCase()) {
            logger.warn('PAYMENT', 'Payment sent to wrong address', {
              expected: this.paymentRecipient,
              received: tx.to
            });
            return {
              valid: false,
              error: 'Payment sent to incorrect recipient'
            };
          }
        } else {
          // Decode the recipient from the Transfer event (topics[2] is the 'to' address)
          const recipient = ethers.getAddress('0x' + transferLog.topics[2].slice(26));

          if (recipient.toLowerCase() !== this.paymentRecipient.toLowerCase()) {
            logger.warn('PAYMENT', 'Payment sent to wrong address', {
              expected: this.paymentRecipient,
              received: recipient
            });
            return {
              valid: false,
              error: 'Payment sent to incorrect recipient'
            };
          }

          // Verify amount from Transfer event (data contains the amount)
          const transferAmount = BigInt(transferLog.data);
          const expectedAmount = ethers.parseUnits(this.paymentAmount, 6);

          if (transferAmount < expectedAmount) {
            logger.warn('PAYMENT', 'Insufficient payment amount', {
              expected: this.paymentAmount,
              received: ethers.formatUnits(transferAmount, 6)
            });
            return {
              valid: false,
              error: `Insufficient payment amount. Expected ${this.paymentAmount} USDC`
            };
          }
        }

        logger.payment('Payment verified successfully', {
          transactionHash,
          from: tx.from,
          to: tx.to,
          confirmations: receipt.confirmations
        });

        return {
          valid: true,
          transactionHash
        };
      } catch (error) {
        logger.error('PAYMENT', 'Error fetching transaction', error);
        return {
          valid: false,
          error: 'Failed to verify transaction on-chain'
        };
      }
    } catch (error) {
      logger.error('PAYMENT', 'Payment verification failed', error);
      return {
        valid: false,
        error: error instanceof Error ? error.message : 'Unknown verification error'
      };
    }
  }

  private getProvider(): ethers.JsonRpcProvider {
    this.initialize();

    if (process.env.X402_RPC_URL) {
      return new ethers.JsonRpcProvider(process.env.X402_RPC_URL);
    }

    const rpcUrls: Record<string, string> = {
      'base': 'https://mainnet.base.org',
      'base-sepolia': 'https://sepolia.base.org'
    };

    const rpcUrl = rpcUrls[this.network] || rpcUrls['base-sepolia'];
    return new ethers.JsonRpcProvider(rpcUrl);
  }

  /**
   * Generate a unique job ID for tracking
   */
  generateJobId(): string {
    return `hd_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  }
}

export const x402Service = new X402PaymentService();
