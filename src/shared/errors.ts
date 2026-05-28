export class HttpError extends Error {
  constructor(public status: number, public override message: string, public details?: unknown) {
    super(message);
  }
}

export class NotFoundError extends HttpError {
  constructor(message: string, details?: unknown) { super(404, message, details); }
}

export class ConflictError extends HttpError {
  constructor(message: string, details?: unknown) { super(409, message, details); }
}

export class ValidationError extends HttpError {
  constructor(message: string, details?: unknown) { super(400, message, details); }
}

export class UnauthorizedError extends HttpError {
  constructor(message = "unauthorized") { super(401, message); }
}

export class ForbiddenError extends HttpError {
  constructor(message = "forbidden") { super(403, message); }
}
