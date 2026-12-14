import assert from 'node:assert/strict';
import test from 'node:test';
import { mdocStatusListId } from '../../config.js';
import { variantStatusConfigId } from '../../issuer-variants-config.js';
import {
  createRevocationJourneyStatusList,
  credentialStatusCapacity,
  credentialStatusRegistry,
  REVOCATION_JOURNEY_STATUS_CONFIG_ID,
  revocationJourneyCreatePath,
  revocationJourneyStatusRequest,
  STATUS_LIST_TEST_TTL_SECONDS,
} from './status.js';

test('credentialStatusRegistry uses the database when no S3 bucket is set', () => {
  const bucket = process.env.CREDENTIAL_STATUS_S3_BUCKET;
  const region = process.env.CREDENTIAL_STATUS_S3_REGION;
  delete process.env.CREDENTIAL_STATUS_S3_BUCKET;
  delete process.env.CREDENTIAL_STATUS_S3_REGION;
  try {
    assert.deepEqual(credentialStatusRegistry(), { type: 'database' });
  } finally {
    restore('CREDENTIAL_STATUS_S3_BUCKET', bucket);
    restore('CREDENTIAL_STATUS_S3_REGION', region);
  }
});

test('credentialStatusRegistry publishes to S3 when the bucket and region are set', () => {
  const bucket = process.env.CREDENTIAL_STATUS_S3_BUCKET;
  const region = process.env.CREDENTIAL_STATUS_S3_REGION;
  const accessKey = process.env.CREDENTIAL_STATUS_S3_ACCESS_KEY_ID;
  const secret = process.env.CREDENTIAL_STATUS_S3_SECRET_KEY;
  process.env.CREDENTIAL_STATUS_S3_BUCKET = 'status-lists';
  process.env.CREDENTIAL_STATUS_S3_REGION = 'eu-central-1';
  delete process.env.CREDENTIAL_STATUS_S3_ACCESS_KEY_ID;
  delete process.env.CREDENTIAL_STATUS_S3_SECRET_KEY;
  try {
    assert.deepEqual(credentialStatusRegistry(), {
      type: 'aws',
      bucketName: 'status-lists',
      region: 'eu-central-1',
    });
  } finally {
    restore('CREDENTIAL_STATUS_S3_BUCKET', bucket);
    restore('CREDENTIAL_STATUS_S3_REGION', region);
    restore('CREDENTIAL_STATUS_S3_ACCESS_KEY_ID', accessKey);
    restore('CREDENTIAL_STATUS_S3_SECRET_KEY', secret);
  }
});

test('credentialStatusCapacity turns on auto-rollover only when CREDENTIAL_STATUS_AUTO_ROLLOVER is true', () => {
  const value = process.env.CREDENTIAL_STATUS_AUTO_ROLLOVER;
  try {
    delete process.env.CREDENTIAL_STATUS_AUTO_ROLLOVER;
    assert.equal(credentialStatusCapacity(), undefined);
    process.env.CREDENTIAL_STATUS_AUTO_ROLLOVER = 'false';
    assert.equal(credentialStatusCapacity(), undefined);
    process.env.CREDENTIAL_STATUS_AUTO_ROLLOVER = 'true';
    assert.deepEqual(credentialStatusCapacity(), { autoRollover: true });
    process.env.CREDENTIAL_STATUS_AUTO_ROLLOVER = 'yes';
    assert.throws(() => credentialStatusCapacity(), /must be 'true' or 'false'/);
  } finally {
    restore('CREDENTIAL_STATUS_AUTO_ROLLOVER', value);
  }
});

test('the revocation journey creates its own short-TTL list and leaves an existing one in place', async () => {
  const credentialType = process.env.CREDENTIAL_TYPE;
  const ctx = {
    tenantPath: 'waltid.waltid-tenant01',
    ctx: { docSignerPem: 'mdl-leaf' },
    orgClient: { get: async (path: string) => ({ data: { pem: path.includes('.pid-provider-ca/') ? 'pid-ca' : 'pid-leaf' } }) },
  } as never;
  let request: Record<string, unknown>;
  try {
    process.env.CREDENTIAL_TYPE = 'mdl';
    assert.deepEqual((await revocationJourneyStatusRequest(ctx)).x5Chain, ['mdl-leaf']);
    assert.equal(mdocStatusListId(), 'token-status-list-cwt');
    process.env.CREDENTIAL_TYPE = 'pid';
    request = await revocationJourneyStatusRequest(ctx);
    assert.deepEqual(request.x5Chain, ['pid-leaf']);
    assert.equal(mdocStatusListId(), 'token-status-list-cwt-pid');
    assert.equal(variantStatusConfigId({ format: 'mdoc', kms: true }), 'token-status-list-cwt-aws-kms-pid');
  } finally {
    restore('CREDENTIAL_TYPE', credentialType);
  }
  assert.equal((request.config as { ttl: number }).ttl, STATUS_LIST_TEST_TTL_SECONDS);
  assert.equal(request.config && (request.config as { type: string }).type, 'TokenStatusList');
  const target = `waltid.waltid-tenant01.credential-status.${REVOCATION_JOURNEY_STATUS_CONFIG_ID}`;
  assert.equal(revocationJourneyCreatePath(target).includes(REVOCATION_JOURNEY_STATUS_CONFIG_ID), true);
  assert.equal(revocationJourneyCreatePath(target).includes('token-status-list-cwt/'), false);

  const calls: string[] = [];
  const conflict = await createRevocationJourneyStatusList(async (path) => {
    calls.push(path);
    throw Object.assign(new Error('already exists'), { status: 409 });
  }, target, request);
  assert.equal(conflict, 'exists');
  assert.deepEqual(calls, [revocationJourneyCreatePath(target)]);

  await assert.rejects(
    createRevocationJourneyStatusList(async () => {
      throw Object.assign(new Error('unavailable'), { status: 503 });
    }, target, request),
    /unavailable/,
  );
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
