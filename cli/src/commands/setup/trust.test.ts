import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CommandContext } from '../../context.js';
import { Config } from '../../config.js';
import {
  ensureIssuerTrustSource,
  loadRelyingPartyIntoTrustRegistry,
  pinWallet2RequestObjectTrustAnchor,
} from './trust.js';

const SOFTWARE_PEM = '-----BEGIN CERTIFICATE-----\nU09GVFdBUkU=\n-----END CERTIFICATE-----';
const KMS_PEM = '-----BEGIN CERTIFICATE-----\nS01T\n-----END CERTIFICATE-----';
const IACA_PEM = '-----BEGIN CERTIFICATE-----\nIACA\n-----END CERTIFICATE-----';

const SOFTWARE_CERT_ID = 'verifier-request-signing-cert';
const KMS_CERT_ID = 'aws-kms-verifier-request-signing-cert';

const KMS_OPTIONS = {
  certId: KMS_CERT_ID,
  sourceId: 'journey-rp-aws-kms-local',
  entityId: 'journey-test-rp-aws-kms',
  legalName: 'Walt CLI Journey Test Relying Party (AWS KMS)',
  sourceUrl: 'local://journey-rp-aws-kms',
};

type SourceSummary = { sourceId: string; assurance?: { accepted?: boolean } };

function der(pem: string): string {
  return pem.replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s/g, '');
}

/** Certificates in the LoTE a load request uploads, as DER base64. */
function uploadedCertificates(body: unknown): string[] {
  const lote = JSON.parse((body as { content: string }).content);
  return lote.LoTE.TrustedEntitiesList.flatMap((entity: any) =>
    entity.TrustedEntityServices.flatMap((service: any) =>
      (service.ServiceInformation.ServiceDigitalIdentity.X509Certificates ?? []).map((c: any) => c.val)
    )
  );
}

class FakeOrgClient {
  /** Bodies posted to sources/load */
  posts: unknown[] = [];
  /** Leaf PEMs posted to resolve/certificate-chain */
  resolves: string[] = [];
  resolveRoles: string[] = [];
  puts: Array<{ path: string; body: unknown }> = [];
  sources: SourceSummary[] = [];
  /** If set, the source list the registry reports once a load was attempted */
  sourcesAfterLoad: SourceSummary[] | null = null;
  /** Stored certificate per x509 store id */
  certificates: Record<string, string> = { [SOFTWARE_CERT_ID]: SOFTWARE_PEM, [KMS_CERT_ID]: KMS_PEM };
  /** Relying-party source ids holding each certificate, keyed by DER base64 */
  registered: Record<string, string[]> = {};
  walletConfig: Record<string, unknown> = { configuration: {} };
  postResult: { data: Record<string, unknown> } = {
    data: {
      success: true,
      entitiesLoaded: 1,
      servicesLoaded: 1,
      identitiesLoaded: 1,
      assurance: { accepted: true },
    },
  };
  postError: { status?: number; message?: string } | null = null;

  register(pem: string, sourceId: string) {
    (this.registered[der(pem)] ??= []).push(sourceId);
  }

  async get(path: string) {
    if (path.endsWith('/sources')) return { data: this.sources };
    if (path.endsWith('/configuration/view')) return { data: this.walletConfig };
    for (const [certId, pem] of Object.entries(this.certificates)) {
      if (path.includes(`.${certId}/x509-store-api/`)) return { data: { certificatePem: pem } };
    }
    return { data: { certificatePem: IACA_PEM } };
  }

  async post(path: string, body: unknown) {
    if (path.endsWith('/resolve/certificate-chain')) {
      const leaf = (body as { certificateChainPemOrDer: string[] }).certificateChainPemOrDer[0];
      this.resolves.push(leaf);
      this.resolveRoles.push((body as { expectedEntityType: string }).expectedEntityType);
      const holders = this.registered[der(leaf)] ?? [];
      if (holders.length === 0) return { data: { decision: 'NOT_TRUSTED' } };
      if (holders.length > 1) return { data: { decision: 'MULTIPLE_MATCHES' } };
      return { data: { decision: 'TRUSTED', matchedSource: { sourceId: holders[0] } } };
    }
    this.posts.push(body);
    if (this.sourcesAfterLoad) this.sources = this.sourcesAfterLoad;
    if (this.postError) throw this.postError;
    // Like the registry, a load replaces the data held under its source id.
    const { sourceId } = body as { sourceId: string };
    for (const holders of Object.values(this.registered)) {
      holders.splice(0, holders.length, ...holders.filter((id) => id !== sourceId));
    }
    for (const cert of uploadedCertificates(body)) (this.registered[cert] ??= []).push(sourceId);
    return this.postResult;
  }

  async put(path: string, body: unknown) {
    this.puts.push({ path, body });
    return { data: {} };
  }
}

function context(): { ctx: CommandContext; client: FakeOrgClient } {
  const config: Config = {
    baseUrl: 'enterprise.localhost',
    organization: 'waltid',
    tenant: 'waltid-tenant01',
    email: 'admin@example.test',
    password: 'secret',
    port: 7500,
    superadminToken: '',
    devModeToken: '',
    adminEmail: 'admin@example.test',
    adminPassword: 'secret',
  };
  const ctx = new CommandContext(config, mkdtempSync(join(tmpdir(), 'rp-trust-')));
  const client = new FakeOrgClient();
  Object.assign(ctx, { orgClient: client });
  return { ctx, client };
}

test('fresh RP import posts the verifier request-signing leaf once and checks it resolves', async () => {
  const { ctx, client } = context();
  await loadRelyingPartyIntoTrustRegistry(ctx);
  assert.equal(client.posts.length, 1);
  assert.deepEqual(uploadedCertificates(client.posts[0]), [der(SOFTWARE_PEM)]);
  assert.deepEqual(client.resolves, [SOFTWARE_PEM]);
  assert.deepEqual(client.resolveRoles, ['ACCESS_CERTIFICATE_PROVIDER']);
  const uploaded = JSON.parse((client.posts[0] as { content: string }).content);
  assert.equal(uploaded.LoTE.ListAndSchemeInformation.LoTEType, 'http://uri.etsi.org/19602/LoTEType/EUWRPACProvidersList');
});

test('a fresh RP import fails when another source already holds the same leaf', async () => {
  const { ctx, client } = context();
  client.register(KMS_PEM, 'journey-rp-local');
  await assert.rejects(
    () => loadRelyingPartyIntoTrustRegistry(ctx, KMS_OPTIONS),
    /journey-rp-aws-kms-local does not hold the current certificate aws-kms-verifier-request-signing-cert: registry decision MULTIPLE_MATCHES/,
  );
  assert.equal(client.posts.length, 1);
});

test('an already accepted RP source is reused without another import', async () => {
  const { ctx, client } = context();
  client.sources = [{ sourceId: 'journey-rp-local', assurance: { accepted: true } }];
  client.register(SOFTWARE_PEM, 'journey-rp-local');
  await loadRelyingPartyIntoTrustRegistry(ctx);
  assert.equal(client.posts.length, 0);
  assert.deepEqual(client.resolves, [SOFTWARE_PEM]);
});

test('a duplicate-looking failure is propagated when the source stays unaccepted', async () => {
  const { ctx, client } = context();
  client.postError = { status: 409, message: 'Duplicate target' };
  client.sources = [{ sourceId: 'journey-rp-local', assurance: { accepted: false } }];
  await assert.rejects(
    () => loadRelyingPartyIntoTrustRegistry(ctx),
    /not accepted/,
  );
  assert.equal(client.posts.length, 1);
});

test('a duplicate response is not success when the current leaf resolves to another source', async () => {
  const { ctx, client } = context();
  client.postError = { status: 409, message: 'Duplicate target' };
  client.sourcesAfterLoad = [{ sourceId: 'journey-rp-local', assurance: { accepted: true } }];
  client.register(SOFTWARE_PEM, 'other-rp-source');
  await assert.rejects(
    () => loadRelyingPartyIntoTrustRegistry(ctx),
    /journey-rp-local does not hold the current certificate verifier-request-signing-cert: it resolves to relying-party source other-rp-source instead/,
  );
  assert.equal(client.posts.length, 1);
  assert.deepEqual(client.resolves, [SOFTWARE_PEM]);
});

test('a second RP leaf loads the KMS certificate as its own source and skips once accepted', async () => {
  const { ctx, client } = context();
  client.sources = [{ sourceId: 'journey-rp-local', assurance: { accepted: true } }];
  client.register(SOFTWARE_PEM, 'journey-rp-local');
  await loadRelyingPartyIntoTrustRegistry(ctx, KMS_OPTIONS);
  assert.equal(client.posts.length, 1);
  const body = client.posts[0] as { sourceId: string; sourceUrl: string; content: string };
  assert.equal(body.sourceId, 'journey-rp-aws-kms-local');
  assert.equal(body.sourceUrl, 'local://journey-rp-aws-kms');
  assert.match(body.content, /journey-test-rp-aws-kms/);
  assert.deepEqual(uploadedCertificates(body), [der(KMS_PEM)]);

  assert.deepEqual(client.resolves, [KMS_PEM]);

  client.sources.push({ sourceId: 'journey-rp-aws-kms-local', assurance: { accepted: true } });
  await loadRelyingPartyIntoTrustRegistry(ctx, KMS_OPTIONS);
  assert.equal(client.posts.length, 1);
  assert.deepEqual(client.resolves, [KMS_PEM, KMS_PEM]);
});

test('an accepted KMS source holding an older leaf stops setup instead of skipping', async () => {
  const { ctx, client } = context();
  const OLD_KMS_PEM = '-----BEGIN CERTIFICATE-----\nT0xE\n-----END CERTIFICATE-----';
  client.sources = [{ sourceId: 'journey-rp-aws-kms-local', assurance: { accepted: true } }];
  client.register(OLD_KMS_PEM, 'journey-rp-aws-kms-local');
  await assert.rejects(
    () => loadRelyingPartyIntoTrustRegistry(ctx, KMS_OPTIONS),
    (error: Error) => {
      assert.match(
        error.message,
        /journey-rp-aws-kms-local does not hold the current certificate aws-kms-verifier-request-signing-cert: registry decision NOT_TRUSTED/,
      );
      // The fix is scoped to this trust registry; it must not point at a datastore reset.
      assert.doesNotMatch(error.message, /--recreate/);
      return true;
    },
  );
  assert.equal(client.posts.length, 0);
  assert.deepEqual(client.resolves, [KMS_PEM]);
});

test('an accepted RP source is not reused when the current leaf resolves to another source', async () => {
  const { ctx, client } = context();
  client.sources = [{ sourceId: 'journey-rp-aws-kms-local', assurance: { accepted: true } }];
  client.register(KMS_PEM, 'journey-rp-local');
  await assert.rejects(
    () => loadRelyingPartyIntoTrustRegistry(ctx, KMS_OPTIONS),
    /journey-rp-aws-kms-local does not hold the current certificate aws-kms-verifier-request-signing-cert: it resolves to relying-party source journey-rp-local instead/,
  );
  assert.equal(client.posts.length, 0);
});

test('Wallet2 Request Object trust pins the IACA CA', async () => {
  const { ctx, client } = context();
  await pinWallet2RequestObjectTrustAnchor(ctx);
  assert.equal(client.puts.length, 1);
  const body = client.puts[0].body as {
    configuration: { requestObjectX509Trust: { x509TrustAnchorsPem: string[] } };
  };
  assert.equal(body.configuration.requestObjectX509Trust.x509TrustAnchorsPem[0], IACA_PEM);
  assert.match(client.puts[0].path, /wallet-service-api\/configuration\/update$/);
});

test('an already pinned IACA is not written again', async () => {
  const { ctx, client } = context();
  client.walletConfig = {
    configuration: {
      requestObjectX509Trust: { x509TrustAnchorsPem: [IACA_PEM] },
    },
  };
  await pinWallet2RequestObjectTrustAnchor(ctx);
  assert.equal(client.puts.length, 0);
});

test('an existing mDL anchor cannot satisfy PID issuer trust', async () => {
  const { ctx, client } = context();
  client.sources = [{ sourceId: 'journey-iaca-local', assurance: { accepted: true } }];
  assert.equal(await ensureIssuerTrustSource(ctx, 'mdl', IACA_PEM), 'journey-iaca-local');
  assert.equal(await ensureIssuerTrustSource(ctx, 'pid', SOFTWARE_PEM), 'journey-pid-ca-local');
  assert.equal(client.posts.length, 1);
  const { content } = client.posts[0] as { content: string };
  assert.ok(content.includes('urn:waltid:trust-service:pid-issuer'));
  assert.ok(content.includes(der(SOFTWARE_PEM)));
  assert.ok(!content.includes('urn:waltid:trust-service:mdl-issuer'));
});
