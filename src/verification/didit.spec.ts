import { createHmac } from 'node:crypto';
import { isValidWebhook, toIdentityStatus } from './didit.js';

const SECRET = 'shared-secret';
const NOW = Date.parse('2026-12-16T12:00:00Z');
const timestamp = String(NOW / 1000);
const body = {
  status: 'Approved',
  session_id: 's1',
  decision: { b: 1, a: 'é' },
};

// As Didit computes it: compact JSON with every key sorted
const signature = createHmac('sha256', SECRET)
  .update(
    '{"decision":{"a":"é","b":1},"session_id":"s1","status":"Approved"}',
    'utf8',
  )
  .digest('hex');

describe('Didit webhooks', () => {
  it('accept a body signed with the secret, whatever its key order', () => {
    expect(isValidWebhook(body, signature, timestamp, SECRET, NOW)).toBe(true);
  });

  it('reject a changed body, another secret or an old delivery', () => {
    const changed = { ...body, status: 'Declined' };
    expect(isValidWebhook(changed, signature, timestamp, SECRET, NOW)).toBe(
      false,
    );
    expect(isValidWebhook(body, signature, timestamp, 'other', NOW)).toBe(
      false,
    );
    const late = NOW + 6 * 60_000;
    expect(isValidWebhook(body, signature, timestamp, SECRET, late)).toBe(
      false,
    );
    expect(isValidWebhook(body, undefined, timestamp, SECRET, NOW)).toBe(false);
  });

  it('turn Didit statuses into the account status', () => {
    expect(toIdentityStatus('Approved')).toBe('verified');
    expect(toIdentityStatus('Declined')).toBe('rejected');
    expect(toIdentityStatus('In Review')).toBe('pending');
    expect(toIdentityStatus('Abandoned')).toBe('unverified');
    // Unfinished sessions are not verified, and can be taken up again
    expect(toIdentityStatus('Not Started')).toBe('unverified');
    expect(toIdentityStatus('In Progress')).toBe('unverified');
    expect(toIdentityStatus('Awaiting User')).toBe('unverified');
    expect(toIdentityStatus('Resubmitted')).toBe('pending');
    expect(toIdentityStatus('Something new')).toBeNull();
  });
});
