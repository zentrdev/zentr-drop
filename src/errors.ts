export type ErrorCode =
  | 'INVALID_REQUEST' | 'FILE_TOO_LARGE' | 'TEXT_TOO_LARGE' | 'RATE_LIMITED'
  | 'STORAGE_LOW' | 'STORAGE_FULL' | 'NOT_FOUND' | 'EXPIRED' | 'INVALID_ID'
  | 'UPLOAD_NOT_FOUND' | 'UPLOAD_INCOMPLETE' | 'UNAUTHORIZED'
  | 'FORBIDDEN' | 'AUTH_UNAVAILABLE' | 'AUTH_INVALID'
  | 'UNSAFE_URL' | 'SAFETY_UNAVAILABLE' | 'STORAGE_ERROR' | 'INTERNAL_ERROR'

export class AppError extends Error {
  constructor(public code: ErrorCode, message: string, public status: number) {
    super(message)
  }
}

export const errorBody = (error: AppError) => ({
  success: false as const,
  error: { code: error.code, message: error.message },
})
