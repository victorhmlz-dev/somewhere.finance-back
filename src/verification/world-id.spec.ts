import {
  canonicalNullifier,
  hashSignal,
  isForAccount,
  type WorldIdConfig,
} from './world-id.js';

const config: WorldIdConfig = {
  appId: 'app_test',
  rpId: 'rp_test',
  signingKey: '11'.repeat(32),
  action: 'verify-human',
  environment: 'production',
};
const userId = '550e8400-e29b-41d4-a716-446655440000';

describe('World ID', () => {
  it('hashes a signal as IDKit does', () => {
    // Vectors from @worldcoin/idkit-core's hashSignal
    expect(hashSignal('test')).toBe(
      '0x009c22ff5f21f0b81b113e63f7db6da94fedef11b2119b4088b89664fb9a3cb6',
    );
    expect(hashSignal(userId)).toBe(
      '0x002f779c94a35dceba72fe536ce28c5fea7566753044cdf9da29f6402ea964b7',
    );
  });

  it('spells a nullifier one way, in hex or canonical', () => {
    const hex =
      '0x2bf8406809dcefb1486dadc96c0a897db9bab002053054cf64272db512c6fbd8';
    const canonical = `nil_${hex.slice(2)}`;
    expect(canonicalNullifier(hex)).toBe(canonical);
    expect(canonicalNullifier(canonical)).toBe(canonical);
    expect(canonicalNullifier(BigInt(hex).toString(10))).toBe(canonical);
    expect(canonicalNullifier(hex.slice(2))).toBe(canonical);
  });

  it('accepts only proofs for this account and action', () => {
    const proof = (signal: string, action = 'verify-human') => ({
      protocol_version: '4.0',
      action,
      responses: [{ identifier: 'orb', signal_hash: hashSignal(signal) }],
    });
    expect(isForAccount(config, proof(userId), userId)).toBe(true);
    expect(isForAccount(config, proof('another-user'), userId)).toBe(false);
    expect(isForAccount(config, proof(userId, 'other-action'), userId)).toBe(
      false,
    );
    expect(
      isForAccount(config, { action: 'verify-human', responses: [] }, userId),
    ).toBe(false);
    expect(
      isForAccount(
        config,
        { ...proof(userId), environment: 'staging' },
        userId,
      ),
    ).toBe(false);
    // Legacy proofs are refused
    expect(
      isForAccount(
        config,
        { ...proof(userId), protocol_version: '3.0' },
        userId,
      ),
    ).toBe(false);
  });
});
