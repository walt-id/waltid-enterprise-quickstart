/**
 * Bank-tenant setup: a separate tenant with issuer, wallet, verifier,
 * and supporting services (KMS, X509).
 *
 * Reuses the same setup commands and dependency patterns as the main tenant.
 * Configuration is loaded from cli/bank-tenant.env (see bank-tenant.env.example).
 */

import { CommandContext } from '../../context.js';
import { RESOURCES, KEY_IDS, CERT_IDS } from '../../config.js';
import {
  BankTenantConfig,
  buildBankIssuerServiceConfig,
  buildIssuerTarget,
  buildProfileId,
  BANK_CREDENTIAL_TYPES,
  BANK_ISSUER_CREDENTIAL_TYPE_KEYS,
} from '../../bank-tenant-config.js';
import { setupLogin } from './auth.js';
import { verifyInstalledPidProfile } from './pid-profile.js';
import {
  setupCreateTenant,
  setupCreateWallet,
  setupCreateServices,
  setupLinkX509Dependencies,
} from './tenant.js';
import {
  ensurePidProviderChain,
  setupImportKeys,
  setupCreateIacaCertificate,
  setupCreateDocumentSignerCertificate,
} from './keys.js';

/**
 * Certificate chain for the issuer signing key.
 * The document signer leaf is created with that key as its subject key.
 */
async function buildIssuerSigningKeyX5Chain(
  ctx: CommandContext
): Promise<Array<{ type: string; pemEncodedCertificate: string }> | undefined> {
  if (!ctx.ctx.docSignerPem) {
    try {
      const certResponse = await ctx.orgClient.get(
        `/v1/${ctx.tenantPath}.${RESOURCES.x509Store}.${CERT_IDS.docSignerCert}/x509-store-api/certificates`
      );
      ctx.ctx.docSignerPem =
        certResponse.data.data?.pem ||
        certResponse.data.certificatePem ||
        certResponse.data.pem;
    } catch {
      return undefined;
    }
  }

  // if (!ctx.ctx.iacaPem) {
  //   try {
  //     const certResponse = await ctx.orgClient.get(
  //       `/v1/${ctx.tenantPath}.${RESOURCES.x509Store}.${CERT_IDS.vicalIacaCert}/x509-store-api/certificates`
  //     );
  //     ctx.ctx.iacaPem =
  //       certResponse.data.data?.pem ||
  //       certResponse.data.certificatePem ||
  //       certResponse.data.pem;
  //   } catch {
  //     // IACA is optional in the chain
  //   }
  // }

  const x5Chain: Array<{ type: string; pemEncodedCertificate: string }> = [
    {
      type: 'pem-encoded-x509-certificate-descriptor',
      pemEncodedCertificate: ctx.ctx.docSignerPem,
    },
  ];

  // if (ctx.ctx.iacaPem) {
  //   x5Chain.push({
  //     type: 'pem-encoded-x509-certificate-descriptor',
  //     pemEncodedCertificate: ctx.ctx.iacaPem,
  //   });
  // }

  return x5Chain;
}

/**
 * Initialize wallet with its own KMS (separate from issuer KMS), DID service/store,
 * credential store, and did:key via Wallet2 composable init.
 */
export async function setupBankCreateWallet(ctx: CommandContext): Promise<void> {
  ctx.log('Initialize bank tenant wallet with dedicated KMS and DID', 'BANK-SETUP');
  await setupCreateWallet(ctx, 'key');
  const walletKmsRef = `${ctx.tenantPath}.${RESOURCES.walletKms}`;
  if (ctx.ctx.walletDid) {
    console.log(`   [OK] Wallet DID: ${ctx.ctx.walletDid} (KMS: ${walletKmsRef})`);
  }
}

/** Create verifier2 with public baseUrl from bank-tenant.env */
export async function setupBankCreateVerifier(
  ctx: CommandContext,
  bank: BankTenantConfig
): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Create bank tenant verifier2', 'BANK-SETUP');

  const { created } = await ctx.tolerantCreate(
    'Verifier2 service',
    async () => {
      const request = {
        type: 'verifier2',
        baseUrl: bank.serviceBaseUrl,
        clientMetadata: bank.openId.verifierClientMetadata,
      };
      ctx.saveJson('create-bank-verifier2-request.json', request, step);

      const response = await ctx.orgClient.post(
        `/v1/${ctx.tenantPath}.${RESOURCES.verifier2}/resource-api/services/create`,
        request
      );
      ctx.saveJson('create-bank-verifier2-response.json', response.data, step);
      return response;
    }
  );

  if (created) {
    console.log(`   [OK] Verifier2 created (baseUrl: ${bank.serviceBaseUrl})`);
  }

  await setupBankTransactionDataProfiles(ctx);
}

/** Register the payment transaction types the transfer demo asks the wallet to sign. */
async function setupBankTransactionDataProfiles(ctx: CommandContext): Promise<void> {
  const profiles = [
    {
      type: 'urn:eudi:sca:payment:1',
      displayName: 'SCA Payment',
      fields: ['payload'],
    },
    {
      type: 'payment_card',
      displayName: 'Payment Card',
      fields: ['merchant_name', 'amount'],
    },
  ];

  for (const profile of profiles) {
    const { created } = await ctx.tolerantCreate(
      `Transaction data profile ${profile.type}`,
      async () => ctx.orgClient.post(
        `/v2/${ctx.tenantPath}.${RESOURCES.verifier2}/verifier-service-api/transaction-data-profiles`,
        profile,
      ),
    );
    if (created) {
      console.log(`   [OK] Transaction data profile registered: ${profile.type}`);
    }
  }
}

/** Create issuer2 with EUDI PID and payment account configuration */
export async function setupBankCreateIssuer(
  ctx: CommandContext,
  bank: BankTenantConfig
): Promise<void> {
  const step = ctx.nextStep();
  ctx.log('Create bank tenant issuer2', 'BANK-SETUP');

  if (!bank.keycloak.authorizeUrl || !bank.keycloak.accessTokenUrl) {
    throw new Error(
      'KEYCLOAK_AUTHORIZE_URL and KEYCLOAK_ACCESS_TOKEN_URL are required in cli/bank-tenant.env'
    );
  }

  const { created } = await ctx.tolerantCreate(
    'Issuer2 service',
    async () => {
      let walletAttesterPublicJwk: any = undefined;
      if (process.env.WALLET_ATTESTER_KEY_FILE !== undefined) {
        const walletAttesterKey = ctx.loadKeyFile(process.env.WALLET_ATTESTER_KEY_FILE || '');
         walletAttesterPublicJwk = {
          kty: walletAttesterKey.kty,
          crv: walletAttesterKey.crv,
          x: walletAttesterKey.x,
          y: walletAttesterKey.y,
        };
      }

      const request = buildBankIssuerServiceConfig(ctx.tenantPath, bank, walletAttesterPublicJwk);
      ctx.saveJson('create-bank-issuer2-request.json', request, step);

      const response = await ctx.orgClient.post(
        `/v1/${ctx.tenantPath}.${RESOURCES.issuer}/resource-api/services/create`,
        request
      );
      ctx.saveJson('create-bank-issuer2-response.json', response.data, step);
      return response;
    }
  );

  if (created) {
    console.log(`   [OK] Issuer2 created (baseUrl: ${bank.serviceBaseUrl})`);
  }
}

/** Create issuer credential profiles for each configured credential type */
export async function setupBankCreateIssuerProfiles(ctx: CommandContext): Promise<void> {
  const issuerTarget = buildIssuerTarget(ctx.tenantPath);
  const issuerKeyId = `${ctx.tenantPath}.${RESOURCES.kms}.${KEY_IDS.issuerSigningKey}`;

  for (const key of BANK_ISSUER_CREDENTIAL_TYPE_KEYS) {
    const credentialType = BANK_CREDENTIAL_TYPES[key];
    const profileId = buildProfileId(issuerTarget, credentialType.profileSuffix);
    const step = ctx.nextStep();
    ctx.log(`Create issuer profile: ${credentialType.name}`, 'BANK-SETUP');

    const pidChain = key === 'pid' ? await ensurePidProviderChain(ctx) : undefined;
    const { created } = await ctx.tolerantCreate(
      `Profile ${credentialType.profileSuffix}`,
      async () => {
        const request: Record<string, unknown> = {
          name: credentialType.profileSuffix,
          credentialConfigurationId: credentialType.credentialConfigurationId,
          issuerKeyId,
          credentialData: credentialType.sampleCredentialData,
        };

        // mdoc and SCA both sign with the issuer key. Attach that key's certificate
        // so verifiers can resolve the signer from x5c.
        if (pidChain) {
          request.x5Chain = pidChain.map(pemEncodedCertificate => ({ type: 'pem-encoded-x509-certificate-descriptor', pemEncodedCertificate }));
        } else if (credentialType.format === 'mso_mdoc' || credentialType.profileSuffix === 'sca') {
          const x5Chain = await buildIssuerSigningKeyX5Chain(ctx);
          if (!x5Chain) {
            throw new Error(
              `Document signer certificate required for ${credentialType.name} profile. ` +
                'Ensure setup-create-document-signer-certificate completed successfully.'
            );
          }
          request.x5Chain = x5Chain;
        }

        if (credentialType.profileSuffix === 'sca') {
          request.authorizedTransactionDataTypes = ['urn:eudi:sca:payment:1', 'payment_card'];
        }

        ctx.saveJson(`create-bank-profile-${credentialType.profileSuffix}-request.json`, request, step);

        const response = await ctx.orgClient.post(
          `/v2/${profileId}/issuer-service-api/credentials/profiles`,
          request
        );
        ctx.saveJson(`create-bank-profile-${credentialType.profileSuffix}-response.json`, response.data, step);
        return response;
      }
    );

    if (created) {
      console.log(`   [OK] Profile created: ${profileId}`);
    } else if (pidChain) {
      await verifyInstalledPidProfile(ctx, profileId, { issuerKeyId, credentialConfigurationId: credentialType.credentialConfigurationId, leaf: pidChain[0] });
    }
  }
}

/**
 * Run full bank-tenant setup.
 *
 * Same flow as runAllSetup for core services, minus VICAL/trust/attestation.
 * Issuer KMS binding is in the create request; the only issuer dependency
 * link in main setup is credential-status (not used here).
 */
export async function runBankTenantSetup(
  ctx: CommandContext,
  bank: BankTenantConfig
): Promise<void> {
  console.log('\n=== Bank Tenant Setup ===\n');
  console.log(`Tenant: ${ctx.config.tenant}`);
  console.log(`Tenant path: ${ctx.tenantPath}`);
  console.log(`Service base URL: ${bank.serviceBaseUrl}`);
  console.log(`VCT base URL: ${bank.vctBaseUrl}\n`);

  await setupLogin(ctx);
  await setupCreateTenant(ctx);
  await setupBankCreateVerifier(ctx, bank);
  await setupCreateServices(ctx);
  await setupLinkX509Dependencies(ctx);
  await setupBankCreateWallet(ctx);
  await setupImportKeys(ctx);
  await setupCreateIacaCertificate(ctx);
  await setupCreateDocumentSignerCertificate(ctx);
  await setupBankCreateIssuer(ctx, bank);
  await setupBankCreateIssuerProfiles(ctx);

  console.log('\n[BANK-SETUP] Bank tenant setup completed');
}
