/**
 * Type definitions for Heurist Decode x402 Payment Backend
 */

export interface DecodeRequest {
  source: 'x_video' | 'x_space' | 'audio_url';
  url: string;
  captionFormats?: ('json' | 'srt' | 'vtt')[];
  diarize?: boolean;
  redact?: 'pii' | 'numbers' | 'pci';
  webhookUrl?: string;
}

export interface DecodeResponse {
  job_id: string;
  status: 'completed' | 'processing' | 'failed';
  result?: {
    video_info?: {
      title: string;
      uploader: string;
      duration: number;
      url: string;
      original_url: string;
    };
    space_info?: {
      title: string;
      creator: string;
      duration: number;
      url: string;
    };
    transcript: string;
    ai_summary: string;
    captionDataUrl: string;
    ai_summary_metadata: {
      generated_at: string;
      model: string;
    };
  };
  error?: string;
}

export interface PaymentInfo {
  amount: string;
  currency: string;
  recipient: string;
  network: string;
  chainId: number;
}

export interface X402Headers {
  'X-Require-Payment': string;
  'X-Payment-Amount': string;
  'X-Payment-Currency': string;
  'X-Payment-Recipient': string;
  'X-Payment-Network': string;
  'X-Payment-Chain-Id': string;
}

export interface PaymentVerification {
  valid: boolean;
  transactionHash?: string;
  error?: string;
}

export interface PaymentRecord {
  transactionHash: string;
  wallet: string;
  amount: string;
  url: string;
  date: string;
  timestamp: number;
  network: string;
  currency: string;
}

export interface PaymentHistoryResponse {
  payments: PaymentRecord[];
  total_payments: number;
  total_amount: number;
  currency: string;
}
