/** An expected failure with a stable code the interface can show. Anything else is a bug and becomes a 500. */
export class AppError extends Error {
  /**
   * The bundler can load this module twice (once for route handlers, once for server actions), and then a plain
   * instanceof check fails and an expected 403 turns into a 500. Match on the brand instead.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { __gatebayAppError?: boolean }).__gatebayAppError === true
    );
  }
  readonly __gatebayAppError = true;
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
