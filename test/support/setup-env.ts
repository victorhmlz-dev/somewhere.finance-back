import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import 'dotenv/config';
import { testDatabaseUrl } from './test-database.js';

// Runs in every test file before it imports the app, which reads its
// configuration from process.env first and from the .env file after.

// The test database, never the one of the .env
process.env.DATABASE_URL = testDatabaseUrl();
// Uploaded images go to a temporary folder, not to the real one
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'somewhere-test-uploads-'));
// Request limits are tested on their own; elsewhere they would get in the way
process.env.RATE_LIMIT_ENABLED = 'false';
// Launches are not followed in the background: that would ask the real market
process.env.LAUNCH_TRACKING_ENABLED = 'false';
// No networks from the .env: tests never read real chains nor spend the
// node's quota. A test that needs a chain sets CHAINS itself.
process.env.CHAINS = '';
process.env.EVM_CHAINS = '';
