import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CommandContext } from '../../context.js';
import { setupBankCreateIssuerProfiles } from './bank-tenant.js';
import { setupCreateIssuerProfile } from './issuer.js';
import { runIssuerVariantsSetup } from './issuer-variants.js';

type ProfileRequest = {
  name: string;
  issuerKeyId: string;
  credentialConfigurationId: string;
  x5Chain: (string | ReturnType<typeof pemDescriptor> | ReturnType<typeof storedDescriptor>)[];
  credentialStatus?: { statusCredentialConfig: string };
  authorizedTransactionDataTypes?: string[];
};

function pemDescriptor(pemEncodedCertificate: string) {
  return { type: 'pem-encoded-x509-certificate-descriptor', pemEncodedCertificate };
}

function storedDescriptor(id: string) {
  return { type: 'x509-store-stored-certificate-descriptor', storedCertificateId: `org.bank.x509-store.${id}` };
}

function profileApi() {
  const installed = new Map<string, ProfileRequest>();
  const reads: string[] = [];
  const certificates: Record<string, string> = {
    'vical-doc-signer-cert': 'ISO signer', 'vical-iaca-cert': 'ISO CA',
  };
  const ctx = {
    tenantPath: 'org.bank', ctx: { docSignerPem: 'ISO signer' },
    log() {}, saveJson() {}, nextStep: () => '1', addServiceDependency: async () => {},
    tolerantCreate: CommandContext.prototype.tolerantCreate,
    orgClient: {
      get: async (path: string, options?: { allow?: number[] }) => {
        if (path.endsWith('/x509-store-api/certificates')) {
          const id = path.split('/')[2].split('.').at(-1)!;
          if (!(id in certificates)) {
            if (options?.allow?.includes(404)) return { status: 404, data: { message: 'not found' } };
            throw Object.assign(new Error('missing certificate'), { status: 404 });
          }
          return { data: { certificatePem: certificates[id] } };
        }
        assert.ok(installed.has(path), path);
        reads.push(path);
        return { data: installed.get(path) };
      },
      post: async (path: string, body: ProfileRequest & { certificateProfile?: string; subjectKeyRef?: string }) => {
        if (path.endsWith('/x509-service-api/certificates')) {
          const id = path.split('/')[2].split('.').at(-1)!;
          const isCa = id === 'pid-provider-ca';
          assert.equal(body.certificateProfile, isCa ? 'iso-iaca-root' : 'etsi-pid-provider');
          assert.equal(body.subjectKeyRef, isCa ? 'org.bank.kms.pid-provider-ca' : 'org.bank.kms.issuer-signing-key');
          certificates[id] = isCa ? 'PID CA' : 'PID provider';
          return { data: { certificatePem: certificates[id] } };
        }
        if (path.endsWith('/issuer-service-api/credentials/profiles')) {
          if (installed.has(path)) throw Object.assign(new Error('conflict'), { status: 409 });
          installed.set(path, body);
        }
        return { data: {} };
      },
    },
  } as unknown as CommandContext;
  return { ctx, installed, reads };
}

test('bank setup sends the provider chain for PID and the ISO signer for mDL and SCA', async () => {
  const { ctx, installed, reads } = profileApi();
  await setupBankCreateIssuerProfiles(ctx);
  const profile = (name: string) => installed.get(`/v2/org.bank.issuer2.${name}/issuer-service-api/credentials/profiles`)!;
  assert.deepEqual(profile('pid').x5Chain, [pemDescriptor('PID provider'), pemDescriptor('PID CA')]);
  assert.equal(profile('pid').issuerKeyId, 'org.bank.kms.issuer-signing-key');
  for (const name of ['mdl', 'sca']) assert.deepEqual(profile(name).x5Chain, [pemDescriptor('ISO signer')]);
  assert.deepEqual(profile('sca').authorizedTransactionDataTypes, ['urn:eudi:sca:payment:1', 'payment_card']);
  profile('pid').x5Chain[1] = storedDescriptor('vical-iaca-cert');
  await assert.rejects(setupBankCreateIssuerProfiles(ctx), /x5Chain signer/);
  assert.deepEqual(reads, ['/v2/org.bank.issuer2.pid/issuer-service-api/credentials/profiles']);
});

test('default and status-enabled PID setup detect old installed resources and accept the migrated profile', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pid-profile-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = { CREDENTIAL_TYPE: process.env.CREDENTIAL_TYPE, ISSUER_VARIANTS: process.env.ISSUER_VARIANTS, ISSUER_VARIANTS_FILE: process.env.ISSUER_VARIANTS_FILE };
  t.after(() => { for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  } });
  Object.assign(process.env, { CREDENTIAL_TYPE: 'pid', ISSUER_VARIANTS: 'mdoc+status', ISSUER_VARIANTS_FILE: join(dir, 'variants.tsv') });
  const { ctx, installed, reads } = profileApi();
  for (const setup of [setupCreateIssuerProfile, runIssuerVariantsSetup]) {
    await setup(ctx);
    const [path, profile] = [...installed.entries()].at(-1)!;
    const [leaf, ca] = profile.x5Chain;
    const status = profile.credentialStatus;
    if (status) {
      profile.credentialStatus = { statusCredentialConfig: status.statusCredentialConfig.replace(/-pid$/, '') };
      await assert.rejects(setup(ctx), /credentialStatus/);
      profile.credentialStatus = status;
    }
    profile.x5Chain[0] = pemDescriptor('ISO signer');
    await assert.rejects(setup(ctx), /x5Chain signer/);
    for (const chain of [[leaf, pemDescriptor('ISO CA')], [leaf], [leaf, ca, ca], [ca, leaf]]) {
      profile.x5Chain = chain;
      await assert.rejects(setup(ctx), /x5Chain/);
    }
    // Enterprise also accepts a legacy PEM string and a certificate-store reference.
    profile.x5Chain = ['PID provider', storedDescriptor('pid-provider-ca')];
    await setup(ctx);
    assert.deepEqual(profile.x5Chain, ['PID provider', storedDescriptor('pid-provider-ca')]);
    assert.equal(reads.at(-1), path);
  }
});

test('status-enabled SD-JWT variant setup checks an installed profile on rerun', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sdjwt-profile-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = { CREDENTIAL_TYPE: process.env.CREDENTIAL_TYPE, ISSUER_VARIANTS: process.env.ISSUER_VARIANTS, ISSUER_VARIANTS_FILE: process.env.ISSUER_VARIANTS_FILE };
  t.after(() => { for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  } });
  delete process.env.CREDENTIAL_TYPE;
  Object.assign(process.env, { ISSUER_VARIANTS: 'sdjwt+status', ISSUER_VARIANTS_FILE: join(dir, 'variants.tsv') });
  const { ctx, installed, reads } = profileApi();
  await runIssuerVariantsSetup(ctx);
  const [path, profile] = [...installed.entries()].at(-1)!;
  assert.deepEqual(profile.x5Chain, [pemDescriptor('ISO signer'), pemDescriptor('ISO CA')]);
  assert.ok(profile.credentialStatus);

  // A correctly configured profile passes on rerun, also as a legacy PEM string or a certificate-store reference.
  await runIssuerVariantsSetup(ctx);
  assert.equal(reads.at(-1), path);
  profile.x5Chain = ['ISO signer', storedDescriptor('vical-iaca-cert')];
  await runIssuerVariantsSetup(ctx);
  const correctChain = profile.x5Chain;

  // Every failing rerun stops before the targets are written, so the operator never sees the profile as ready.
  const tsv = process.env.ISSUER_VARIANTS_FILE!;
  const rejectsBeforeExport = async (check: RegExp | ((error: Error) => boolean)) => {
    await rm(tsv, { force: true });
    await assert.rejects(runIssuerVariantsSetup(ctx), check);
    assert.equal(existsSync(tsv), false);
  };

  // A wrong signing key or missing status list stops setup even when the chain is correct.
  const { issuerKeyId, credentialStatus } = profile;
  Object.assign(profile, { issuerKeyId: 'org.bank.kms.other-key' });
  delete profile.credentialStatus;
  await rejectsBeforeExport(/SD-JWT profile .* differs in issuerKeyId .*, credentialStatus .*PUT the profile back.*check credentials already issued/s);
  Object.assign(profile, { issuerKeyId, credentialStatus });

  // A profile created before SD-JWT variants carried a chain stops setup, and its credentials need reissuing.
  for (const chain of [undefined, []]) {
    profile.x5Chain = chain as ProfileRequest['x5Chain'];
    await rejectsBeforeExport(new RegExp(
      'SD-JWT profile .* has no x5Chain.*/v1/org\\.bank\\.x509-store\\.vical-doc-signer-cert/.*' +
        '/v1/org\\.bank\\.x509-store\\.vical-iaca-cert/.*reissue credentials', 's'));
  }

  // A different leaf fails Verifier2's status check, so credentials issued with it need reissuing.
  profile.x5Chain = [pemDescriptor('ISO CA'), pemDescriptor('ISO signer')];
  await rejectsBeforeExport(/leaf that is not the document signer.*unless it certifies the same key.*reissue the credentials issued with the other leaf/s);

  // Other differences are reported together with the chain.
  delete profile.credentialStatus;
  await rejectsBeforeExport(/leaf that is not the document signer.*also differs in credentialStatus/s);
  profile.credentialStatus = credentialStatus;

  // A leaf referencing a certificate missing from the store is reported as such, not as a different signer.
  profile.x5Chain = [storedDescriptor('deleted-signer'), pemDescriptor('ISO CA')];
  await rejectsBeforeExport((error: Error) => {
    assert.match(error.message, /leaf that cannot be resolved.*PUT the profile back/s);
    assert.doesNotMatch(error.message, /not the document signer|reissue/);
    return true;
  });

  // A matching leaf passes Verifier2's status check: setup stops for the chain update but asks for no reissue.
  for (const chain of [
    [pemDescriptor('ISO signer')],
    [pemDescriptor('ISO signer'), pemDescriptor('ISO signer')],
    [storedDescriptor('vical-doc-signer-cert'), storedDescriptor('deleted-ca')],
  ]) {
    profile.x5Chain = chain;
    await rejectsBeforeExport((error: Error) => {
      assert.match(error.message, /document signer as its x5Chain leaf.*chain difference alone does not require reissuance.*Quickstart's chain: GET .*PUT the profile back/s);
      assert.doesNotMatch(error.message, /reissue (the )?credentials|check credentials already issued/);
      return true;
    });
  }

  // A matching leaf with a different status list reports the list without promising that issued credentials verify.
  profile.x5Chain = [pemDescriptor('ISO signer')];
  profile.credentialStatus = { statusCredentialConfig: 'token-status-list-jwt-aws-kms' };
  await rejectsBeforeExport((error: Error) => {
    assert.match(error.message, /document signer as its x5Chain leaf.*also differs in credentialStatus.*check credentials already issued/s);
    assert.doesNotMatch(error.message, /pass Verifier2|need no reissue/);
    return true;
  });
  profile.credentialStatus = credentialStatus;

  // Once repaired, the rerun passes and writes the targets again.
  profile.x5Chain = correctChain;
  await rm(tsv, { force: true });
  await runIssuerVariantsSetup(ctx);
  assert.equal(existsSync(tsv), true);
});
