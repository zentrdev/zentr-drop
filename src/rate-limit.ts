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
export class RateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>()

  constructor(private windowMs: number, private maximum: number) {}

  take(key: string, now = Date.now()): boolean {
    const bucket = this.buckets.get(key)
    if (!bucket || now >= bucket.resetAt) {
      if (this.buckets.size >= 10000) {
        for (const [identity, entry] of this.buckets) if (now >= entry.resetAt) this.buckets.delete(identity)
        if (!bucket && this.buckets.size >= 10000) return false
      }
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs })
      return true
    }
    if (bucket.count >= this.maximum) return false
    bucket.count += 1
    return true
  }
}
