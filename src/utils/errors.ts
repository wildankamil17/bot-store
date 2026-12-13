export class AppError extends Error {
  public readonly code: string;
  public readonly userMessage: string;

  public constructor(code: string, message: string, userMessage: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.userMessage = userMessage;
  }
}

export class AuthorizationError extends AppError {
  public constructor(
    message: string,
    userMessage = 'Anda tidak memiliki izin untuk menjalankan aksi ini. Hubungi admin TOKO ACIL jika Anda merasa ini kekeliruan.',
  ) {
    super('FORBIDDEN', message, userMessage);
    this.name = 'AuthorizationError';
  }
}

export class ValidationError extends AppError {
  public constructor(message: string, userMessage: string) {
    super('VALIDATION_ERROR', message, userMessage);
    this.name = 'ValidationError';
  }
}

export class ConfigurationError extends AppError {
  public constructor(message: string, userMessage: string) {
    super('CONFIGURATION_ERROR', message, userMessage);
    this.name = 'ConfigurationError';
  }
}

export class NotFoundError extends AppError {
  public constructor(message: string, userMessage: string) {
    super('NOT_FOUND', message, userMessage);
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends AppError {
  public constructor(message: string, userMessage: string) {
    super('CONFLICT', message, userMessage);
    this.name = 'ConflictError';
  }
}
