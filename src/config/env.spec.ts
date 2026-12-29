import { validateEnv } from './env.js';

const required = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  JWT_SECRET: 'x'.repeat(32),
};

describe('validateEnv', () => {
  it('applies defaults for the optional variables', () => {
    expect(validateEnv(required)).toEqual({
      ...required,
      PORT: 3001,
      FRONT_URL: 'http://localhost:3000',
      PUBLIC_API_URL: 'http://localhost:3001/api',
      JWT_EXPIRES_IN_SECONDS: 604800,
      CHAINS: [],
      INDEXER_POLL_MS: 4000,
      UPLOAD_DIR: 'uploads',
      UPLOAD_DAILY_LIMIT: 30,
      RATE_LIMIT_ENABLED: true,
      LAUNCH_TRACKING_ENABLED: true,
      TRUST_PROXY: 0,
      // Without it, users sign in with a wallet signature only
      PRIVY_APP_ID: null,
      DIDIT: null,
      WORLD_ID: null,
      R2: null,
      // Without it, a creator's history starts with the Radar
      ETHERSCAN_API_KEY: null,
      ETHERSCAN_CHAINS: ['ethereum'],
    });
  });

  it.each([
    ['RATE_LIMIT_ENABLED', 'maybe'],
    ['LAUNCH_TRACKING_ENABLED', 'maybe'],
    ['TRUST_PROXY', '-1'],
    ['UPLOAD_DAILY_LIMIT', '0'],
    ['ETHERSCAN_CHAINS', 'ethereum,polygon'],
  ])('rejects an invalid %s', (name, value) => {
    expect(() => validateEnv({ ...required, [name]: value })).toThrow(
      new RegExp(name),
    );
  });

  it('builds the default PUBLIC_API_URL from PORT and drops a final slash', () => {
    expect(validateEnv({ ...required, PORT: '4000' }).PUBLIC_API_URL).toBe(
      'http://localhost:4000/api',
    );
    expect(
      validateEnv({ ...required, PUBLIC_API_URL: 'https://api.example.com/' })
        .PUBLIC_API_URL,
    ).toBe('https://api.example.com');
  });

  it('rejects an invalid PUBLIC_API_URL', () => {
    expect(() => validateEnv({ ...required, PUBLIC_API_URL: 'nope' })).toThrow(
      /PUBLIC_API_URL/,
    );
  });

  it('parses PORT from its string form', () => {
    expect(validateEnv({ ...required, PORT: '4000' }).PORT).toBe(4000);
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => validateEnv({ JWT_SECRET: required.JWT_SECRET })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('rejects an invalid PORT', () => {
    expect(() => validateEnv({ ...required, PORT: 'abc' })).toThrow(/PORT/);
  });

  it('rejects an invalid FRONT_URL', () => {
    expect(() => validateEnv({ ...required, FRONT_URL: 'nope' })).toThrow(
      /FRONT_URL/,
    );
  });

  it('rejects a short JWT_SECRET', () => {
    expect(() => validateEnv({ ...required, JWT_SECRET: 'short' })).toThrow(
      /JWT_SECRET/,
    );
  });

  it('takes all of R2 or none of it', () => {
    const r2 = {
      R2_ACCOUNT_ID: 'a'.repeat(32),
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET: 'images',
      R2_PUBLIC_URL: 'https://img.example.com/',
    };
    expect(validateEnv({ ...required, ...r2 }).R2).toEqual({
      accountId: 'a'.repeat(32),
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      bucket: 'images',
      publicUrl: 'https://img.example.com',
    });
    expect(() => validateEnv({ ...required, ...r2, R2_BUCKET: '' })).toThrow(
      /R2_ACCOUNT_ID/,
    );
    expect(() =>
      validateEnv({ ...required, ...r2, R2_PUBLIC_URL: 'http://x.test' }),
    ).toThrow(/R2_PUBLIC_URL/);
    expect(() =>
      validateEnv({ ...required, ...r2, R2_ACCOUNT_ID: 'nope' }),
    ).toThrow(/R2_ACCOUNT_ID/);
  });
});
