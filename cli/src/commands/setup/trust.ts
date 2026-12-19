/**
 * Trust registry setup commands.
 * 
 * Handles:
 * - Trust registry service creation
 * - Trust list imports
 * - ETSI trust registry setup
 */

import { readFileSync, existsSync } from 'fs';
import { basename } from 'path';
import { CommandContext } from '../../context.js';
import { RESOURCES, CERT_IDS } from '../../config.js';
import {
  getStoredCertificatePem,
  setupCreateVerifierRequestSigningCertificate,
  setupGenerateVerifierRequestSigningKey,
} from './keys.js';
import { linkVerifier2ToKms } from './tenant.js';
import {
  buildCertificateAnchorLote,
  LOTE_TYPE_EU_WRP_RC_PROVIDERS,
  MDL_ISSUER_SERVICE_TYPE,
  RELYING_PARTY_SERVICE_TYPE,
} from '../../trust-registry/index.js';

/** Create trust registry service */
export async function setupCreateTrustRegistry(ctx: CommandContext): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Create trust registry service', 'SETUP');

  const { created } = await ctx.tolerantCreate(
    'Trust registry service',
    async () => {
      const request = {
        type: 'trust-registry'
      };
      ctx.saveJson('create-trust-registry-request.json', request, step);

      const response = await ctx.orgClient.post(
        `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/resource-api/services/create`,
        request
      );
      ctx.saveJson('create-trust-registry-response.json', response.data, step);
      return response;
    }
  );

  if (created) {
    console.log(`   [OK] Trust registry created`);
  }
}

/** Import trust list from file */
export async function setupImportTrustList(ctx: CommandContext, filePath: string): Promise<void> {
  const step = ctx.nextStep();
  ctx.log(`Import trust list: ${basename(filePath)}`, 'SETUP');

  if (!existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const content = readFileSync(filePath, 'utf-8');
  const fileName = basename(filePath);
  const sourceId = fileName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9-_]/g, '-');

  const request = {
    sourceId,
    content,
    acceptancePolicy: 'ALLOW_UNSIGNED',
  };
  ctx.saveJson('import-trust-list-request.json', request, step);

  const response = await ctx.orgClient.post(
    `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/trust-registry-api/sources/load`,
    request
  );
  ctx.saveJson('import-trust-list-response.json', response.data, step);

  ctx.ctx.trustRegistrySourceId = sourceId;
  console.log(`   [OK] Trust list imported: ${sourceId}`);
  console.log(`        Entities: ${response.data.entitiesLoaded || 0}`);
  console.log(`        Services: ${response.data.servicesLoaded || 0}`);
  console.log(`        Identities: ${response.data.identitiesLoaded || 0}`);
}

/** Link Verifier2 to Trust Registry */
export async function linkVerifier2ToTrustRegistry(ctx: CommandContext): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Link Verifier2 to Trust Registry (via service dependency)', 'FLOW');

  const trustRegistryTarget = `${ctx.tenantPath}.${RESOURCES.trustRegistry}`;
  const verifier2Target = `${ctx.tenantPath}.${RESOURCES.verifier2}`;

  try {
    await ctx.addServiceDependency(
      `/v2/${verifier2Target}/verifier-service-api/dependencies/add`,
      trustRegistryTarget
    );
    console.log(`   [OK] Trust registry linked to verifier2: ${trustRegistryTarget}`);
  } catch (error: any) {
    if (error.status === 409 || error.message?.includes('already')) {
      console.log(`   [SKIP] Trust registry already linked to verifier2`);
    } else {
      throw error;
    }
  }
}

/**
 * Link Wallet2 to Trust Registry so relying-party identities can join the JAR
 * trust store. This journey still pins the IACA as a CA via
 * pinWallet2RequestObjectTrustAnchor: PKIX looks up the leaf's issuer, and an
 * RP LoTE leaf is not a CA.
 */
export async function linkWallet2ToTrustRegistry(ctx: CommandContext): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Link Wallet2 to Trust Registry (via service dependency)', 'FLOW');

  const trustRegistryTarget = `${ctx.tenantPath}.${RESOURCES.trustRegistry}`;
  const walletTarget = `${ctx.tenantPath}.${RESOURCES.wallet}`;

  try {
    await ctx.addServiceDependency(
      `/v2/${walletTarget}/wallet-service-api/dependencies/add`,
      trustRegistryTarget
    );
    console.log(`   [OK] Trust registry linked to wallet: ${trustRegistryTarget}`);
  } catch (error: any) {
    if (error.status === 409 || error.message?.includes('already')) {
      console.log(`   [SKIP] Trust registry already linked to wallet`);
    } else {
      throw error;
    }
  }
}

/** Import public trust lists from URLs */
export async function importPublicTrustLists(ctx: CommandContext): Promise<void> {
  const publicTrustLists = [
    {
      sourceId: 'at-tsl-authenticated',
      url: 'https://www.signatur.rtr.at/vertrauensliste.xml',
      description: 'Austrian TSL (XML format, XMLDSig integrity verified)',
      acceptancePolicy: 'REQUIRE_VALID_SIGNATURE',
    },
    {
      sourceId: 'de-tsl-authenticated',
      url: 'https://tl.bundesnetzagentur.de/TL-DE.xml',
      description: 'German TSL (XML format, RSASSA-PSS/MGF1-SHA256 XMLDSig integrity verified)',
      acceptancePolicy: 'REQUIRE_VALID_SIGNATURE',
    },
    {
      sourceId: 'it-tsl-authenticated',
      url: 'https://eidas.agid.gov.it/TL/TSL-IT.xml',
      description: 'Italian TSL (XML format, XMLDSig integrity verified)',
      acceptancePolicy: 'REQUIRE_VALID_SIGNATURE',
    },
    {
      sourceId: 'eu-lotl',
      url: 'https://ec.europa.eu/tools/lotl/eu-lotl.xml',
      description: 'EU LoTL (signed pointer list; member lists are not loaded automatically)',
      acceptancePolicy: 'REQUIRE_VALID_SIGNATURE',
    },
  ];
  
  for (const trustList of publicTrustLists) {
    const step = ctx.nextStep();
    ctx.log(`Import: ${trustList.description}`, 'FLOW');
    
    const request = {
      sourceId: trustList.sourceId,
      url: trustList.url,
      acceptancePolicy: trustList.acceptancePolicy,
    };
    ctx.saveJson(`import-${trustList.sourceId}-request.json`, request, step);
    
    try {
      const response = await ctx.orgClient.post(
        `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/trust-registry-api/sources/load`,
        request
      );
      ctx.saveJson(`import-${trustList.sourceId}-response.json`, response.data, step);
      
      if (response.data.success) {
        console.log(`   [OK] ${trustList.sourceId} loaded`);
        console.log(`        Entities: ${response.data.entitiesLoaded || 0}`);
        console.log(`        Services: ${response.data.servicesLoaded || 0}`);
        console.log(`        Identities: ${response.data.identitiesLoaded || 0}`);
      } else {
        console.log(`   [WARN] ${trustList.sourceId} load failed: ${response.data.error}`);
      }
    } catch (error: any) {
      const errMsg = error.message || error.response?.data?.message || '';
      if (error.status === 409 || 
          errMsg.includes('Duplicate target') || 
          errMsg.includes('already exists') ||
          errMsg.includes('Overwriting targets')) {
        console.log(`   [SKIP] ${trustList.sourceId} already exists`);
      } else {
        console.log(`   [WARN] Failed to import ${trustList.sourceId}: ${errMsg}`);
      }
    }
  }
}

/** Load local IACA certificate into trust registry */
export async function loadIacaIntoTrustRegistry(ctx: CommandContext): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Load local IACA certificate into trust registry', 'FLOW');
  
  // First, retrieve the IACA certificate PEM
  let iacaPem = ctx.ctx.iacaPem;
  if (!iacaPem) {
    ctx.log('Retrieving IACA certificate...', 'FLOW');
    try {
      const certResp = await ctx.orgClient.get(
        `/v1/${ctx.tenantPath}.${RESOURCES.x509Store}.${CERT_IDS.vicalIacaCert}/x509-store-api/certificates`
      );
      iacaPem = certResp.data.data?.pem || certResp.data.certificatePem || certResp.data.pem;
      ctx.ctx.iacaPem = iacaPem;
    } catch (error: any) {
      throw new Error(`IACA certificate not found. Run full setup first: ${error.message}`);
    }
  }
  
  if (!iacaPem) {
    throw new Error('IACA certificate PEM is empty');
  }
  
  // Use a fixed sourceId so we can detect duplicates
  const sourceId = 'journey-iaca-local';
  
  const loteSource = buildCertificateAnchorLote(sourceId, 'US', [{
    id: 'journey-test-iaca',
    legalName: 'Walt CLI Journey Test IACA',
    country: 'US',
    serviceName: 'mDL issuing',
    serviceType: MDL_ISSUER_SERVICE_TYPE,
    certificatePem: iacaPem,
  }]);
  
  ctx.saveJson('journey-iaca-lote-source.json', loteSource, step);
  
  const request = {
    sourceId: sourceId,
    content: JSON.stringify(loteSource),
    sourceUrl: 'local://journey-test',
    acceptancePolicy: 'ALLOW_UNSIGNED',
  };
  ctx.saveJson('load-journey-iaca-request.json', request, step);
  
  try {
    const response = await ctx.orgClient.post(
      `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/trust-registry-api/sources/load`,
      request
    );
    ctx.saveJson('load-journey-iaca-response.json', response.data, step);
    
    if (!response.data.success) {
      throw new Error(`Failed to load IACA trust source: ${response.data.error}`);
    }
    
    ctx.ctx.trustRegistrySourceId = sourceId;
    console.log(`   [OK] Journey IACA trust source loaded: ${sourceId}`);
    console.log(`        Entities: ${response.data.entitiesLoaded || 0}`);
    console.log(`        Services: ${response.data.servicesLoaded || 0}`);
    console.log(`        Identities: ${response.data.identitiesLoaded || 0}`);
  } catch (error: any) {
    // Check for duplicate/already exists errors
    const errMsg = error.message || error.response?.data?.message || '';
    if (error.status === 409 || 
        errMsg.includes('Duplicate target') || 
        errMsg.includes('already exists') ||
        errMsg.includes('Overwriting targets')) {
      ctx.ctx.trustRegistrySourceId = sourceId;
      console.log(`   [SKIP] Journey IACA trust source already exists: ${sourceId}`);
    } else {
      throw new Error(`Failed to load IACA trust source: ${errMsg}`);
    }
  }
}

function normalizePem(pem: string): string {
  return pem.replace(/\s/g, '');
}

/**
 * Pin the IACA as Wallet2's Request Object CA.
 *
 * `x509_hash` PKIX looks up the leaf's issuer in the trust store. The journey
 * IACA is a PID/mDL issuer on the trust list, not a relying party, so registry
 * RP identities do not supply it. The leaf still goes in session `x5c`.
 */
export async function pinWallet2RequestObjectTrustAnchor(ctx: CommandContext): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Pin IACA as Wallet2 Request Object trust anchor', 'SETUP');

  const iacaPem = ctx.ctx.iacaPem || (await getStoredCertificatePem(ctx, CERT_IDS.vicalIacaCert));
  if (!iacaPem) {
    throw new Error('IACA certificate not found. Run setup-create-iaca-certificate first.');
  }
  ctx.ctx.iacaPem = iacaPem;

  const walletPath = `${ctx.tenantPath}.${RESOURCES.wallet}`;
  const viewPath = `/v2/${walletPath}/wallet-service-api/configuration/view`;
  const current = (await ctx.orgClient.get(viewPath)).data ?? {};
  ctx.saveJson('wallet2-configuration-view.json', current, step);

  const existingPins: string[] =
    current.configuration?.requestObjectX509Trust?.x509TrustAnchorsPem ?? [];
  if (existingPins.some((pem) => normalizePem(pem) === normalizePem(iacaPem))) {
    console.log('   [SKIP] Wallet2 already pins the IACA as a Request Object trust anchor');
    return;
  }

  const updated = {
    ...current,
    configuration: {
      ...(current.configuration ?? {}),
      requestObjectX509Trust: {
        x509TrustAnchorsPem: [iacaPem, ...existingPins],
      },
    },
  };
  ctx.saveJson('wallet2-configuration-update-request.json', updated, step);
  await ctx.orgClient.put(
    `/v2/${walletPath}/wallet-service-api/configuration/update`,
    updated,
  );
  console.log('   [OK] Wallet2 pins the IACA for x509_hash Request Object authentication');
}

type TrustSourceSummary = {
  sourceId: string;
  assurance?: {
    authenticityState?: string;
    accepted?: boolean;
  };
};

async function getTrustSource(
  ctx: CommandContext,
  sourceId: string,
): Promise<TrustSourceSummary | undefined> {
  const response = await ctx.orgClient.get(
    `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/trust-registry-api/sources`
  );
  const sources = (response.data ?? []) as TrustSourceSummary[];
  return sources.find((source) => source.sourceId === sourceId);
}

function isAcceptedTrustSource(source?: TrustSourceSummary): boolean {
  return source?.assurance?.accepted === true;
}

/**
 * Ask the registry which relying-party source the leaf resolves to, the way the wallet does, and stop
 * unless it is [sourceId]. An accepted source with the right id can still hold an older leaf, for example
 * after the stored certificate was deleted and created again, and the same leaf in a second source makes
 * the wallet see MULTIPLE_MATCHES.
 */
async function requireLeafResolvesToSource(
  ctx: CommandContext,
  leafPem: string,
  certId: string,
  sourceId: string,
): Promise<void> {
  const response = await ctx.orgClient.post(
    `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/trust-registry-api/resolve/certificate-chain`,
    { certificateChainPemOrDer: [leafPem], expectedEntityType: 'RELYING_PARTY_PROVIDER' }
  );
  const decision: string | undefined = response.data?.decision;
  const matchedSourceId: string | undefined = response.data?.matchedSource?.sourceId;
  if (decision === 'TRUSTED' && matchedSourceId === sourceId) return;
  const found = matchedSourceId && matchedSourceId !== sourceId
    ? `it resolves to relying-party source ${matchedSourceId} instead`
    : `registry decision ${decision ?? 'none'}`;
  throw new Error(
    `Relying-party trust source ${sourceId} does not hold the current certificate ${certId}: ${found}. ` +
      `Reconcile the relying-party sources in this trust registry so that only ${sourceId} holds ${certId}; ` +
      `loading the current certificate under source ID ${sourceId} (trust-registry-api/sources/load) replaces that source's data.`
  );
}

export type RelyingPartyTrustSourceOptions = {
  /** x509 store id of the request-signing leaf to trust */
  certId: string;
  sourceId: string;
  entityId: string;
  legalName: string;
  sourceUrl: string;
};

const DEFAULT_RELYING_PARTY_SOURCE: RelyingPartyTrustSourceOptions = {
  certId: CERT_IDS.verifierRequestSigningCert,
  sourceId: 'journey-rp-local',
  entityId: 'journey-test-rp',
  legalName: 'Walt CLI Journey Test Relying Party',
  sourceUrl: 'local://journey-rp',
};

/**
 * Load a verifier request-signing leaf as a relying-party LoTE.
 * The IACA stays a PID/mDL issuer identity; reusing it here makes
 * `etsi-trust-list` report MULTIPLE_MATCHES on the issuer chain.
 * JAR PKIX uses the IACA PEM pin from pinWallet2RequestObjectTrustAnchor,
 * not this leaf.
 */
export async function loadRelyingPartyIntoTrustRegistry(
  ctx: CommandContext,
  options: RelyingPartyTrustSourceOptions = DEFAULT_RELYING_PARTY_SOURCE
): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Load relying-party identities into trust registry', 'FLOW');

  const { certId, sourceId, entityId, legalName, sourceUrl } = options;
  const leafPem = await getStoredCertificatePem(ctx, certId);
  if (!leafPem) {
    throw new Error(`Verifier request-signing certificate ${certId} not found. Create it before loading it as a relying party.`);
  }

  const existing = await getTrustSource(ctx, sourceId);
  if (isAcceptedTrustSource(existing)) {
    await requireLeafResolvesToSource(ctx, leafPem, certId, sourceId);
    console.log(`   [SKIP] Journey relying-party trust source already loaded and accepted: ${sourceId}`);
    return;
  }

  const loteSource = buildCertificateAnchorLote(
    sourceId,
    'US',
    [{
      id: entityId,
      legalName,
      country: 'US',
      serviceName: 'OpenID4VP relying party',
      serviceType: RELYING_PARTY_SERVICE_TYPE,
      certificatePem: leafPem,
    }],
    LOTE_TYPE_EU_WRP_RC_PROVIDERS
  );

  ctx.saveJson(`${sourceId}-lote-source.json`, loteSource, step);

  const request = {
    sourceId,
    content: JSON.stringify(loteSource),
    sourceUrl,
    acceptancePolicy: 'ALLOW_UNSIGNED',
  };
  ctx.saveJson(`load-${sourceId}-request.json`, request, step);

  let response;
  try {
    response = await ctx.orgClient.post(
      `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/trust-registry-api/sources/load`,
      request
    );
    ctx.saveJson(`load-${sourceId}-response.json`, response.data, step);

    if (!response.data.success || response.data.assurance?.accepted === false) {
      throw new Error(
        `Failed to load relying-party trust source: ${response.data.error || 'source was not accepted'}`
      );
    }
  } catch (error: any) {
    const errMsg = error.message || error.response?.data?.message || '';
    const isDuplicate = error.status === 409 ||
        errMsg.includes('Duplicate target') ||
        errMsg.includes('already exists') ||
        errMsg.includes('Overwriting targets');
    if (isDuplicate) {
      const after = await getTrustSource(ctx, sourceId);
      if (isAcceptedTrustSource(after)) {
        await requireLeafResolvesToSource(ctx, leafPem, certId, sourceId);
        console.log(`   [SKIP] Journey relying-party trust source already exists and is accepted: ${sourceId}`);
        return;
      }
      throw new Error(
        `Relying-party trust source ${sourceId} exists but is not accepted; refusing to treat a failed import as success`
      );
    }
    throw new Error(`Failed to load relying-party trust source: ${errMsg}`);
  }
  // A successful load can still leave the wallet with MULTIPLE_MATCHES if another source holds this leaf.
  await requireLeafResolvesToSource(ctx, leafPem, certId, sourceId);
  console.log(`   [OK] Journey relying-party trust source loaded: ${sourceId}`);
  console.log(`        Entities: ${response.data.entitiesLoaded || 0}`);
  console.log(`        Services: ${response.data.servicesLoaded || 0}`);
  console.log(`        Identities: ${response.data.identitiesLoaded || 0}`);
}

/** List all trust sources */
export async function listTrustSources(ctx: CommandContext): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('List trust sources', 'FLOW');
  
  const response = await ctx.orgClient.get(
    `/v1/${ctx.tenantPath}.${RESOURCES.trustRegistry}/trust-registry-api/sources`
  );
  ctx.saveJson('list-trust-sources-response.json', response.data, step);
  
  const sources = response.data as Array<{
    sourceId: string;
    displayName?: string;
    sourceFamily?: string;
    format?: string;
    freshnessState?: string;
    territory?: string;
    entitiesCount?: number;
    assurance?: {
      authenticityState?: string;
      accepted?: boolean;
    };
  }>;
  
  console.log(`   [OK] Trust registry has ${sources.length} source(s):`);
  for (const src of sources) {
    const authenticity = src.assurance?.authenticityState || 'UNKNOWN';
    const authIcon = src.assurance?.accepted ? '[y]' : '[n]';
    console.log(`        ${authIcon} ${src.sourceId}`);
    console.log(`           Family: ${src.sourceFamily || 'unknown'}, Format: ${src.format || 'unknown'}`);
    console.log(`           Territory: ${src.territory || '?'}, Freshness: ${src.freshnessState || 'UNKNOWN'}`);
    console.log(`           Authenticity: ${authenticity}`);
  }
  
  console.log('');
  console.log('   [y] AUTHENTICATED = signature and independently trusted signer verified');
  console.log('   [y] INTEGRITY_VERIFIED = signature integrity verified; signer trust not evaluated');
  console.log('   [y] UNVERIFIED = explicitly admitted unsigned or unchecked source');
  console.log('   [n] FAILED/UNKNOWN = source is not active for trust resolution');
}

/** Complete ETSI trust registry setup */
export async function setupEtsiTrustRegistry(ctx: CommandContext): Promise<void> {
  console.log('\n=== Setting up ETSI Trust Registry ===\n');
  
  console.log('--- Step 1: Create Trust Registry Service ---');
  await setupCreateTrustRegistry(ctx);

  console.log('\n--- Step 2: Link Verifier2 to Trust Registry ---');
  await linkVerifier2ToTrustRegistry(ctx);

  console.log('\n--- Step 3: Import Public Trust Lists ---');
  await importPublicTrustLists(ctx);

  console.log('\n--- Step 4: Load Local IACA Certificate ---');
  await loadIacaIntoTrustRegistry(ctx);

  console.log('\n--- Step 5: Create Verifier Request-Signing Key and Certificate ---');
  await setupGenerateVerifierRequestSigningKey(ctx);
  await setupCreateVerifierRequestSigningCertificate(ctx);
  await linkVerifier2ToKms(ctx);

  console.log('\n--- Step 6: Pin IACA as Wallet2 Request Object CA ---');
  await pinWallet2RequestObjectTrustAnchor(ctx);

  console.log('\n--- Step 7: Load Relying-Party Identities ---');
  await loadRelyingPartyIntoTrustRegistry(ctx);

  console.log('\n--- Step 8: Link Wallet2 to Trust Registry ---');
  await linkWallet2ToTrustRegistry(ctx);

  console.log('\n--- Step 9: List Trust Sources ---');
  await listTrustSources(ctx);

  console.log('\n[SETUP] ETSI Trust Registry setup complete');
}
