/**
 * Structured logging utility for x402 payment backend
 */

type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

class Logger {
  private isDevelopment: boolean;

  constructor() {
    this.isDevelopment = process.env.NODE_ENV !== 'production';
  }

  private log(level: LogLevel, operation: string, message: string, data?: any) {
    const timestamp = new Date().toISOString();
    const logEntry = {
      timestamp,
      level,
      operation,
      message,
      ...(data && { data })
    };

    const colorMap: Record<LogLevel, string> = {
      DEBUG: '\x1b[36m', // Cyan
      INFO: '\x1b[32m',  // Green
      WARN: '\x1b[33m',  // Yellow
      ERROR: '\x1b[31m'  // Red
    };
    const reset = '\x1b[0m';

    if (this.isDevelopment || level !== 'DEBUG') {
      console.log(
        `${colorMap[level]}[${timestamp}] ${level} ${reset}${operation}: ${message}`,
        data ? JSON.stringify(data, null, 2) : ''
      );
    }
  }

  debug(operation: string, message: string, data?: any) {
    this.log('DEBUG', operation, message, data);
  }

  info(operation: string, message: string, data?: any) {
    this.log('INFO', operation, message, data);
  }

  warn(operation: string, message: string, data?: any) {
    this.log('WARN', operation, message, data);
  }

  error(operation: string, message: string, error?: any) {
    this.log('ERROR', operation, message, error instanceof Error ? {
      message: error.message,
      stack: error.stack
    } : error);
  }

  payment(message: string, data?: any) {
    this.info('PAYMENT', message, data);
  }

  x402(message: string, data?: any) {
    this.info('X402', message, data);
  }
}

export const logger = new Logger();
