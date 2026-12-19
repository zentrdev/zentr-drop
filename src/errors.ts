/*
The contents of this file are subject to the Common Public Attribution License Version 1.0
(the “License”); you may not use this file except in compliance with the License. You may
obtain a copy of the License at https://github.com/zentrdev/zentr-drop/blob/main/LICENSE. The
License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been
added to cover use of software over a computer network and provide for limited attribution for
the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit
B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF
ANY KIND, either express or implied. See the License for the specific language governing
rights and limitations under the License.
The Original Code is Zentr Drop.
The Initial Developer of the Original Code is zentrdev. All portions of the code written by
zentrdev are Copyright (c) 2026 zentrdev. All Rights Reserved.
*/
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
