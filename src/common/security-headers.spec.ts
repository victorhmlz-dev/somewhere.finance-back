import type { NextFunction, Request, Response } from 'express';
import { SECURITY_HEADERS, securityHeaders } from './security-headers.js';

const answer = () => {
  const headers: Record<string, string> = {};
  const res = {
    set: (name: string | Record<string, string>, value?: string) => {
      if (typeof name === 'string') headers[name] = value ?? '';
      else Object.assign(headers, name);
      return res;
    },
  };
  return { res: res as unknown as Response, headers };
};

describe('securityHeaders', () => {
  it('marks every answer as data that cannot be framed or run', () => {
    const { res, headers } = answer();
    const next = vi.fn();
    securityHeaders({ secure: false } as Request, res, next as NextFunction);
    expect(headers).toEqual(SECURITY_HEADERS);
    expect(headers['Content-Security-Policy']).toContain("default-src 'none'");
    expect(next).toHaveBeenCalledOnce();
  });

  it('asks for HTTPS only over HTTPS', () => {
    const { res, headers } = answer();
    securityHeaders({ secure: true } as Request, res, vi.fn() as NextFunction);
    expect(headers['Strict-Transport-Security']).toMatch(/^max-age=63072000/);
  });
});
