/**
 * Issuer trust on issuance, through a Trust Registry.
 *
 * A Wallet2 service that enables `issuanceTrust` stores a received credential only if the Trust Registry
 * linked to the wallet lists the credential's signer for the role its type needs: `PID_PROVIDER` for an
 * EUDI PID, `ATTESTATION_PROVIDER` for every other credential.
 *
 *   --demo-wallet-issuer-trust   Seven acts, each with an expected HTTP status, reason and stored count.
 *
 * The demo creates its own wallet, issuers and registry, named after one run id, and reuses the tenant's
 * issuer signing key, document signer certificate and IACA from `--setup-all`.
 */
import { mkdirSync } from 'fs';
import { CommandContext } from '../context.js';
import { CERT_IDS, CREDENTIAL_TYPES, KEY_IDS, RESOURCES } from '../config.js';
import { setupLogin } from '../commands/setup/index.js';
import {
  certificateValidityWindow,
  createGeneratedCertificate,
  getStoredCertificatePem,
  isoSubjectDn,
  kmsKeyRef,
} from '../commands/setup/keys.js';
import {
  buildCertificateAnchorLote,
  createListSigner,
  ListSigner,
  LOTE_TYPE_EU_PID_PROVIDERS,
  LOTE_TYPE_EU_PUB_EAA_PROVIDERS,
  signList,
} from '../trust-registry/index.js';

const PID = CREDENTIAL_TYPES.pid;
const ISSUER_SERVICE_TYPE = 'urn:waltid:trust-service:credential-issuer';
const DEMO_ISSUER = 'Demo PID Provider';
const OTHER_ISSUER = 'Other PID Provider';

/** Issuer2 limits token requests per issuer and minute, see `issuer2_token_endpoint` in config/rate-limit.conf. */
const RATE_LIMIT_WAIT_MS = 61_000;

interface Run {
  id: string;
  listSigner: ListSigner;
  docSignerPem: string;
  /** The issuer's CA. Lists name the CA, the credential carries the document signer it issued. */
  iacaPem: string;
  otherCaPem: string;
  walletTarget: string;
  holderKeyRef: string;
  registryTarget: string;
}

interface Expected {
  status: number;
  /** Failure reason of a refused credential; absent if it is stored. */
  reason?: 'ISSUER_NOT_TRUSTED' | 'ISSUER_TRUST_UNAVAILABLE';
  /** What the linked registry decides about the document signer certificate; absent if none is linked. */
  registry?: 'TRUSTED' | 'NOT_TRUSTED';
}

interface Attempt {
  status: number;
  reason?: string;
  credentialIds: string[];
  detail: string;
}

// ============================================================================
// Setup: list operator, wallet, issuers, registry
// ============================================================================

async function createKey(ctx: CommandContext, keyId: string): Promise<void> {
  await ctx.orgClient.post(
    `/v1/${ctx.tenantPath}.${RESOURCES.kms}.${keyId}/kms-service-api/keys/generate`,
    { backend: 'jwk', keyType: 'secp256r1' }
  );
}

/** The CA of another PID provider, so that a list can name somebody else. */
async function createOtherCa(ctx: CommandContext, run: string): Promise<string> {
  const step = ctx.nextStep();
  ctx.log('Create the CA of another PID provider', 'SETUP');
  const keyId = `${run}-other-ca-key`;
  await createKey(ctx, keyId);
  const pem = await createGeneratedCertificate(
    ctx,
    `${run}-other-ca-cert`,
    {
      selfSigned: true,
      issuerKeyRef: kmsKeyRef(ctx, keyId),
      subjectKeyRef: kmsKeyRef(ctx, keyId),
      subjectDn: isoSubjectDn({ country: 'AT', commonName: `${OTHER_ISSUER} CA`, organizationName: OTHER_ISSUER }),
      ...certificateValidityWindow(365),
      basicConstraintsCa: true,
      keyUsage: ['keyCertSign', 'cRLSign'],
    },
    'other-ca',
    step
  );
  console.log(`   [OK] ${OTHER_ISSUER} CA created`);
  return pem;
}

/** A fresh Wallet2. Issuance trust is off by default. */
async function createWallet(ctx: CommandContext, run: string): Promise<Pick<Run, 'walletTarget' | 'holderKeyRef'>> {
  const step = ctx.nextStep();
  ctx.log('Create a wallet', 'SETUP');
  const tenant = ctx.tenantPath;
  const walletTarget = `${tenant}.${run}-wallet`;
  const kmsTarget = `${tenant}.${run}-wallet-kms`;
  const didStoreTarget = `${tenant}.${run}-wallet-didstore`;
  const holderKeyRef = `${kmsTarget}.holder-key`;
  const request = {
    wallet: {
      createIfNotFound: true,
      target: walletTarget,
      kms: {
        createIfNotFound: true,
        target: kmsTarget,
        key: { createIfNotFound: true, target: holderKeyRef, config: { backend: 'jwk', keyType: 'secp256r1' } },
      },
      didStore: { createIfNotFound: true, target: didStoreTarget },
      didService: {
        createIfNotFound: true,
        target: `${tenant}.${run}-wallet-did-service`,
        dependencies: [kmsTarget, didStoreTarget],
        did: { createIfNotFound: true, target: `${didStoreTarget}.holder-did`, type: 'jwk' },
      },
      credentialStore: { createIfNotFound: true, target: `${tenant}.${run}-wallet-credentialstore` },
    },
  };
  ctx.saveJson('init-wallet-request.json', request, step);
  await ctx.orgClient.post(`/v1/${tenant}/resource-api/services/init`, request);
  console.log(`   [OK] Wallet ${walletTarget} created`);
  return { walletTarget, holderKeyRef };
}

/**
 * Issuer2 whose PID credentials carry the document signer certificate and are signed with `issuerKeyId`.
 * The demo issuer uses the certificate's key; the impostor uses another one.
 */
async function createIssuer(ctx: CommandContext, run: Run, name: string, issuerKeyId: string): Promise<string> {
  const step = ctx.nextStep();
  ctx.log(`Create issuer "${name}"`, 'SETUP');
  const issuerTarget = `${ctx.tenantPath}.${run.id}-${name}`;
  const request = {
    type: 'issuer2',
    _id: issuerTarget,
    tokenKeyId: kmsKeyRef(ctx, KEY_IDS.issuerSigningKey),
    kms: `${ctx.tenantPath}.${RESOURCES.kms}`,
    credentialConfigurations: {
      [PID.docType]: {
        format: 'mso_mdoc',
        doctype: PID.docType,
        scope: PID.docType,
        credential_signing_alg_values_supported: [-7, -9],
        cryptographic_binding_methods_supported: ['cose_key'],
        proof_types_supported: { jwt: { proof_signing_alg_values_supported: ['ES256'] } },
      },
    },
  };
  ctx.saveJson(`${name}-create-request.json`, request, step);
  await ctx.orgClient.post(`/v1/${issuerTarget}/resource-api/services/create`, request);

  const profile = {
    name: 'pid',
    credentialConfigurationId: PID.docType,
    issuerKeyId,
    x5Chain: [{ type: 'pem-encoded-x509-certificate-descriptor', pemEncodedCertificate: run.docSignerPem }],
    credentialData: { [PID.namespace]: PID.credentialData },
  };
  ctx.saveJson(`${name}-profile-request.json`, profile, step);
  await ctx.orgClient.post(`/v2/${issuerTarget}.pid/issuer-service-api/credentials/profiles`, profile);
  console.log(`   [OK] Issuer ${issuerTarget} created`);
  return issuerTarget;
}

async function prepareRun(ctx: CommandContext): Promise<Run> {
  const id = process.env.WIT_RUN_ID || `wit-${Date.now().toString(36)}`;
  const docSignerPem = await getStoredCertificatePem(ctx, CERT_IDS.docSignerCert);
  const iacaPem = await getStoredCertificatePem(ctx, CERT_IDS.vicalIacaCert);
  if (!docSignerPem || !iacaPem) {
    throw new Error(
      `Certificates '${CERT_IDS.docSignerCert}' and '${CERT_IDS.vicalIacaCert}' not found. ` +
      'Run the default setup first: npx tsx walt.ts'
    );
  }
  console.log(`   Run id: ${id}`);
  const listSigner = await createListSigner(ctx, id);
  const otherCaPem = await createOtherCa(ctx, id);
  const wallet = await createWallet(ctx, id);
  const registryTarget = `${ctx.tenantPath}.${id}-registry`;
  await ctx.orgClient.post(`/v1/${registryTarget}/resource-api/services/create`, { type: 'trust-registry' });
  return { id, listSigner, docSignerPem, iacaPem, otherCaPem, ...wallet, registryTarget };
}

// ============================================================================
// Wallet configuration and trust lists
// ============================================================================

/** Enable issuance trust, then read it back: a stack without the feature drops or rejects the setting. */
async function enableIssuanceTrust(ctx: CommandContext, run: Run): Promise<void> {
  const step = ctx.nextStep();
  const path = `/v2/${run.walletTarget}/wallet-service-api/configuration`;
  const current = (await ctx.orgClient.get(`${path}/view`)).data ?? {};
  const request = {
    ...current,
    configuration: {
      ...(current.configuration ?? {}),
      issuanceTrust: { enabled: true, requireAuthenticatedSource: true },
    },
  };
  ctx.saveJson('enable-issuance-trust-request.json', request, step);
  await ctx.orgClient.put(`${path}/update`, request);

  const updated = (await ctx.orgClient.get(`${path}/view`)).data;
  ctx.saveJson('enable-issuance-trust-readback.json', updated, step);
  const trust = updated?.configuration?.issuanceTrust;
  if (trust?.enabled !== true || trust?.requireAuthenticatedSource !== true) {
    throw new Error('The wallet did not keep "issuanceTrust": this stack does not support issuer trust on issuance');
  }
}

/**
 * Sign a list that names one issuer CA and load (or replace, same list type) it in the run's registry.
 * A rejected load stops the demo instead of letting a later act pass for the wrong reason.
 */
async function publishList(
  ctx: CommandContext,
  run: Run,
  list: 'pid-providers' | 'attestation-providers',
  legalName: string,
  certificatePem: string
): Promise<void> {
  const step = ctx.nextStep();
  const sourceId = `${run.id}-${list}`;
  const lote = buildCertificateAnchorLote(
    sourceId,
    'AT',
    [{
      id: `${sourceId}-entity`,
      legalName,
      country: 'AT',
      serviceName: 'Credential issuer',
      serviceType: ISSUER_SERVICE_TYPE,
      certificatePem,
    }],
    list === 'pid-providers' ? LOTE_TYPE_EU_PID_PROVIDERS : LOTE_TYPE_EU_PUB_EAA_PROVIDERS
  );
  ctx.saveJson(`${sourceId}-lote.json`, lote, step);
  const response = await ctx.orgClient.post(`/v1/${run.registryTarget}/trust-registry-api/sources/load`, {
    sourceId,
    content: signList(run.listSigner, lote),
    acceptancePolicy: 'REQUIRE_AUTHENTICATED',
    trustedSignerCertificates: [run.listSigner.certificatePem],
  });
  ctx.saveJson(`${sourceId}-load-response.json`, response.data, step);
  if (response.data?.success !== true) {
    throw new Error(`List "${sourceId}" was not loaded: ${response.data?.error ?? JSON.stringify(response.data)}`);
  }
}

// ============================================================================
// Receipt
// ============================================================================

async function storedCredentials(ctx: CommandContext, run: Run): Promise<number> {
  const response = await ctx.orgClient.get(`/v2/${run.walletTarget}/wallet-service-api/credentials`);
  if (!Array.isArray(response.data)) {
    throw new Error(`Unexpected credential list: ${JSON.stringify(response.data).slice(0, 200)}`);
  }
  return response.data.length;
}

/** Create a pre-authorized offer and let the wallet receive it. Never throws for HTTP errors. */
async function receiveOnce(ctx: CommandContext, run: Run, issuerTarget: string, label: string): Promise<Attempt> {
  const step = ctx.nextStep();
  const offer = await ctx.orgClient.post(`/v2/${issuerTarget}.pid/issuer-service-api/credentials/offers`, {
    authMethod: 'PRE_AUTHORIZED',
  });
  const request = { offerUrl: offer.data.credentialOffer, keyReference: run.holderKeyRef };
  ctx.saveJson(`${label}-receive-request.json`, request, step);
  let status: number;
  let body: any;
  try {
    const response = await ctx.orgClient.post(
      `/v2/${run.walletTarget}/wallet-service-api/credentials/receive/pre-authorized`,
      request
    );
    status = response.status;
    body = response.data;
  } catch (error: any) {
    if (!error.status) throw error;
    status = error.status;
    body = error.response?.data;
  }
  ctx.saveJson(`${label}-receive-response.json`, { status, body }, step);
  const detail = typeof body === 'string' ? body : JSON.stringify(body ?? null);
  return {
    status,
    reason: body?.failure?.reason,
    credentialIds: Array.isArray(body?.credentialIds) ? body.credentialIds : [],
    detail: detail.length > 220 ? `${detail.slice(0, 217)}...` : detail,
  };
}

/** A rate limited token request never reaches the trust check, so wait and try once more. */
async function receive(ctx: CommandContext, run: Run, issuerTarget: string, label: string): Promise<Attempt> {
  const result = await receiveOnce(ctx, run, issuerTarget, label);
  if (result.status !== 429) return result;
  console.log(`    (token endpoint rate limited, waiting ${RATE_LIMIT_WAIT_MS / 1000} s)`);
  await new Promise(resolve => setTimeout(resolve, RATE_LIMIT_WAIT_MS));
  return receiveOnce(ctx, run, issuerTarget, `${label}-retry`);
}

/** What the registry itself says about the document signer certificate as a PID provider. */
async function registryView(ctx: CommandContext, run: Run): Promise<any> {
  const response = await ctx.orgClient.post(`/v1/${run.registryTarget}/trust-registry-api/resolve/certificate-chain`, {
    certificateChainPemOrDer: [run.docSignerPem],
    expectedEntityType: 'PID_PROVIDER',
  });
  return response.data;
}

function describeDecision(decision: any): string {
  if (!decision?.matchedSource) return `${decision?.decision ?? 'UNKNOWN'}, the issuer is not on a PID provider list`;
  const entity = decision.matchedEntity;
  const parts = [decision.decision];
  if (entity?.entityType) parts.push(`"${entity.legalName}" as ${entity.entityType}`);
  parts.push(`list "${decision.matchedSource.sourceId}" is ${decision.sourceFreshness}`);
  return parts.join(', ');
}

async function demoAct(
  ctx: CommandContext,
  run: Run,
  issuerTarget: string,
  title: string,
  narrative: string,
  expected: Expected
): Promise<boolean> {
  console.log(`\n--- ${title} ---`);
  console.log(`    ${narrative}`);
  const problems: string[] = [];

  if (expected.registry) {
    const view = await registryView(ctx, run);
    console.log(`    Trust Registry says:  ${describeDecision(view)}`);
    if (view?.decision !== expected.registry) problems.push(`registry decision ${view?.decision}, wanted ${expected.registry}`);
  } else {
    console.log('    Trust Registry says:  (no registry is linked to the wallet)');
  }

  const before = await storedCredentials(ctx, run);
  const result = await receive(ctx, run, issuerTarget, title.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  const after = await storedCredentials(ctx, run);
  console.log(`    Wallet receives PID:  HTTP ${result.status}, ${result.reason ?? (result.status === 200 ? 'accepted' : result.detail)}`);
  console.log(`    Credentials stored:   ${before} before, ${after} after`);

  const wantStored = expected.reason ? 0 : 1;
  if (result.status !== expected.status) problems.push(`HTTP ${result.status}, wanted ${expected.status}`);
  if (result.reason !== expected.reason) problems.push(`reason ${result.reason ?? 'none'}, wanted ${expected.reason ?? 'none'}`);
  if (after - before !== wantStored) problems.push(`${after - before} stored, wanted ${wantStored}`);
  if (result.credentialIds.length !== wantStored) {
    problems.push(`${result.credentialIds.length} credential id(s) returned, wanted ${wantStored}`);
  }
  console.log(`    ${problems.length === 0 ? '[as expected]' : `[UNEXPECTED] ${problems.join('; ')}`}`);
  return problems.length === 0;
}

// ============================================================================
// Demo
// ============================================================================

export async function flowWalletIssuerTrustDemo(ctx: CommandContext): Promise<void> {
  console.log('\n==============================================================');
  console.log('  Demo: A wallet that stores credentials only from listed issuers');
  console.log('==============================================================');
  console.log('  Before it stores a credential, the wallet asks its Trust Registry');
  console.log('  whether the signer is listed for that credential type. It holds no');
  console.log('  issuer certificates, and only lists signed by the list operator count.');
  console.log('  A refused credential leaves nothing behind in the wallet.\n');
  mkdirSync(ctx.workdir, { recursive: true });

  try {
    await setupLogin(ctx);
    const run = await prepareRun(ctx);
    const issuer = await createIssuer(ctx, run, 'issuer', kmsKeyRef(ctx, KEY_IDS.issuerSigningKey));
    const impostorKeyId = `${run.id}-impostor-key`;
    await createKey(ctx, impostorKeyId);
    const impostor = await createIssuer(ctx, run, 'impostor', kmsKeyRef(ctx, impostorKeyId));
    console.log(`\n  Wallet:          ${run.walletTarget}`);
    console.log(`  Trust Registry:  ${run.registryTarget}  (linked from act 3)`);
    console.log(`  Issuer:          ${issuer}  ("${DEMO_ISSUER}")`);
    console.log(`  Impostor:        ${impostor}`);

    const outcomes = [
      await demoAct(ctx, run, issuer,
        'Act 1: Issuance trust off',
        'The default. The wallet stores the PID without asking anybody.',
        { status: 200 }),
    ];

    await enableIssuanceTrust(ctx, run);
    outcomes.push(await demoAct(ctx, run, issuer,
      'Act 2: Enabled, no registry linked',
      'The wallet cannot decide, so it refuses.',
      { status: 502, reason: 'ISSUER_TRUST_UNAVAILABLE' }));

    await publishList(ctx, run, 'pid-providers', OTHER_ISSUER, run.otherCaPem);
    await ctx.addServiceDependency(`/v2/${run.walletTarget}/wallet-service-api/dependencies/add`, run.registryTarget);
    outcomes.push(await demoAct(ctx, run, issuer,
      'Act 3: Unknown issuer',
      `The registry is linked. Its PID Providers List names "${OTHER_ISSUER}", not "${DEMO_ISSUER}".`,
      { status: 422, reason: 'ISSUER_NOT_TRUSTED', registry: 'NOT_TRUSTED' }));

    await publishList(ctx, run, 'attestation-providers', DEMO_ISSUER, run.iacaPem);
    outcomes.push(await demoAct(ctx, run, issuer,
      'Act 4: Listed for the wrong role',
      `"${DEMO_ISSUER}" is listed, but only as an attestation provider. A PID needs a PID provider.`,
      { status: 422, reason: 'ISSUER_NOT_TRUSTED', registry: 'NOT_TRUSTED' }));

    await publishList(ctx, run, 'pid-providers', DEMO_ISSUER, run.iacaPem);
    outcomes.push(await demoAct(ctx, run, issuer,
      'Act 5: Listed as PID provider',
      'The list operator signs and publishes a PID Providers List that names the issuer CA.',
      { status: 200, registry: 'TRUSTED' }));

    outcomes.push(await demoAct(ctx, run, impostor,
      'Act 6: Impostor with the listed certificate',
      'Another issuer sends the listed certificate, but signs with its own key.',
      { status: 422, reason: 'ISSUER_NOT_TRUSTED', registry: 'TRUSTED' }));

    await publishList(ctx, run, 'pid-providers', OTHER_ISSUER, run.otherCaPem);
    outcomes.push(await demoAct(ctx, run, issuer,
      'Act 7: Issuer removed',
      `"${DEMO_ISSUER}" is taken off the PID Providers List, for example after a security incident.`,
      { status: 422, reason: 'ISSUER_NOT_TRUSTED', registry: 'NOT_TRUSTED' }));

    const passed = outcomes.filter(Boolean).length;
    console.log(`\n  ${passed} of ${outcomes.length} acts as expected.`);
    if (passed !== outcomes.length) throw new Error('The demo did not behave as expected');
    console.log('  From act 3 on, only the lists changed: the wallet and issuers kept their configuration.');
    console.log('\n  Demo complete.\n');
  } finally {
    ctx.saveHttpLog();
    console.log(`Logs saved to: ${ctx.workdir}`);
  }
}
