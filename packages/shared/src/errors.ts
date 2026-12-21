/** An expected failure with a stable code the interface can show. Anything else is a bug and becomes a 500. */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }
}
export const notFound = (what = 'not_found') => new AppError(what, 404);
export const forbidden = (why = 'forbidden') => new AppError(why, 403);
export const conflict = (why: string, message?: string) => new AppError(why, 409, message);
export const invalid = (why: string, details?: unknown) =>
  new AppError(why, 400, undefined, details);
