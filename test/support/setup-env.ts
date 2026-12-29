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
// Nor the Didit account of the .env: no test may call the real Didit. A test
// that needs verification sets all three itself, with Didit faked.
process.env.DIDIT_API_KEY = '';
process.env.DIDIT_WORKFLOW_ID = '';
process.env.DIDIT_WEBHOOK_SECRET = '';
// Nor the Etherscan key: wallet histories are never read for real in tests
process.env.ETHERSCAN_API_KEY = '';
// Nor the World ID account: tests set it, with World faked
process.env.WORLD_ID_APP_ID = '';
process.env.WORLD_ID_RP_ID = '';
process.env.WORLD_ID_SIGNING_KEY = '';
process.env.WORLD_ID_ACTION = '';
process.env.WORLD_ID_ENVIRONMENT = '';
// Nor the R2 bucket: images go to the temporary folder above
process.env.R2_ACCOUNT_ID = '';
process.env.R2_ACCESS_KEY_ID = '';
process.env.R2_SECRET_ACCESS_KEY = '';
process.env.R2_BUCKET = '';
process.env.R2_PUBLIC_URL = '';
