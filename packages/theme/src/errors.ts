export type ThemeErrorCode =
  | 'invalid_manifest'
  | 'invalid_archive'
  | 'archive_too_large'
  | 'missing_asset'
  | 'css_too_large';

export class ThemeError extends Error {
  readonly code: ThemeErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ThemeErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ThemeError';
    this.code = code;
    this.details = details;
  }
}
