// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// HTTP-mapped errors. server.ts turns any HttpError into `{ error, details? }`
// with the matching status. Messages must never include raw SQL / driver text.

export class HttpError extends Error {
  constructor(public status: number, public override message: string, public details?: unknown) {
    super(message);
  }
}

export class BadRequestError extends HttpError {
  constructor(message = "bad_request", details?: unknown) { super(400, message, details); }
}

export class NotFoundError extends HttpError {
  constructor(message: string, details?: unknown) { super(404, message, details); }
}

export class ConflictError extends HttpError {
  constructor(message: string, details?: unknown) { super(409, message, details); }
}

// Semantic / business-rule validation failure (schema-valid but not acceptable).
export class ValidationError extends HttpError {
  constructor(message: string, details?: unknown) { super(422, message, details); }
}

export class UnauthorizedError extends HttpError {
  constructor(message = "unauthorized") { super(401, message); }
}

export class ForbiddenError extends HttpError {
  constructor(message = "forbidden") { super(403, message); }
}

export class PayloadTooLargeError extends HttpError {
  constructor(message = "payload_too_large") { super(413, message); }
}

export class TooManyRequestsError extends HttpError {
  constructor(message = "too_many_requests", details?: unknown) { super(429, message, details); }
}

export class ServiceUnavailableError extends HttpError {
  constructor(message = "service_unavailable") { super(503, message); }
}
