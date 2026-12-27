import type { NextFunction, Request, Response } from 'express';

/**
 * Headers every answer of the API carries. It only answers JSON and
 * uploaded images, so nothing of it may run as a page, be framed, or be
 * read as another type than the one it declares.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/** Two years, as the HSTS preload list asks. */
const HSTS = 'max-age=63072000; includeSubDomains';

export function securityHeaders(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  res.set(SECURITY_HEADERS);
  // Only over HTTPS: a browser ignores it otherwise
  if (req.secure) res.set('Strict-Transport-Security', HSTS);
  next();
}
