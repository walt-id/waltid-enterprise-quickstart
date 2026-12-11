/**
 * Configuration types, constants, and environment handling for the walt.id CLI.
 * 
 * This module contains all static configuration including:
 * - Resource names and IDs
 * - Type definitions for Config and WaltContext
 * - Environment variable parsing
 * - URL building utilities
 */

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// ============================================================================
// Resource Constants
// ============================================================================

/** Service resource names used in API paths */
export const RESOURCES = {
  wallet: 'wallet',
  issuer: 'issuer2',
  verifier2: 'verifier2',
  x509Service: 'x509-service',
  x509Store: 'x509-store',
  kms: 'kms',
  /** DID service for issuer DIDs */
  didService: 'did-service',
  /** DID store for issuer DIDs */
  didStore: 'did-store',
  /** Dedicated KMS for wallet keys (separate from issuer/x509 KMS) */
  walletKms: 'wallet-kms',
  walletProvider: 'wallet-provider',
  walletDidService: 'wallet-did-service',
  walletDidStore: 'wallet-didstore',
  walletCredentialStore: 'wallet-credentialstore',
  vical: 'vical',
  clientAttester: 'client-attester',
  issuerProfile: 'mdl-profile',
  trustRegistry: 'trust-registry',
  credentialStore: 'credentialstore',
  credentialStatus: 'credential-status',
} as const;

/** Key IDs for cryptographic keys */
export const KEY_IDS = {
  vicalIacaKey: 'vical-iaca-key',
  issuerSigningKey: 'issuer-signing-key',
  vicalSigningKey: 'vical-signing-key',
  attesterSigningKey: 'attester-signing-key',
  verifierRequestSigningKey: 'verifier-request-signing-key',
} as const;

/** Default IDs created by Wallet2 composable init */
export const WALLET_DEFAULT_IDS = {
  key: 'wallet_key',
  did: 'wallet_did',
} as const;

/** Status configuration IDs */
export const STATUS_CONFIG_IDS = {
  tokenStatusListCwt: 'token-status-list-cwt',
} as const;

/** Each PID status list advertises the provider leaf that signed the credential. */
export function mdocStatusListId(baseId: string = STATUS_CONFIG_IDS.tokenStatusListCwt): string {
  return getCredentialType() === 'pid' ? `${baseId}-pid` : baseId;
}

/** Certificate IDs */
export const CERT_IDS = {
  vicalIacaCert: 'vical-iaca-cert',
  docSignerCert: 'vical-doc-signer-cert',
  pidIacaCert: 'pid-provider-ca',
  vicalSignerCert: 'vical-signer-cert',
  verifierRequestSigningCert: 'verifier-request-signing-cert',
} as const;

/** X.509 certificate profiles accepted by POST/PUT `/x509-service-api/certificates` */
export const CERT_PROFILES = {
  isoIacaRoot: 'iso-iaca-root',
  isoDocumentSigner: 'iso-document-signer',
} as const;

/**
 * Validity windows for generated certificates.
 * IACA max is 20 years; document-signer max is 457 days (ISO 18013-5).
 */
export const CERT_VALIDITY_DAYS = {
  iaca: 3650,
  documentSigner: 365,
  verifierRequestSigning: 365,
} as const;

/** Issuer Alternative Name URI used by the default CLI IACA and document signer */
export const CLI_IACA_IAN_URI = 'https://walt-cli.example/iaca';

/** CRL distribution point used by the default CLI document signer */
export const CLI_DS_CRL_URI = 'https://walt-cli.example/crl';

/** mDL document type */
export const MDL_DOC_TYPE = 'org.iso.18013.5.1.mDL';

/** PID (mdoc) document type. Doubles as the mdoc namespace, per ARF Annex 3.01 (PID Rulebook) 3.1.1. */
export const PID_DOC_TYPE = 'eu.europa.ec.eudi.pid.1';

/** Verifier2 client ID */
export const VERIFIER2_CLIENT_ID = 'walt-cli-verifier';
/** id-kp-clientAuth — required for Wallet2 signed Request Object (x509_hash) authentication */
export const CLIENT_AUTH_EKU_OID = '1.3.6.1.5.5.7.3.2';

// ============================================================================
// Credential Type Configuration
// ============================================================================

/** Credential types the CLI's primary use case can issue and verify */
export type CredentialType = 'mdl' | 'pid';

/** Per-credential-type doctype, namespace, verification claims and sample issuer data */
export interface CredentialTypeConfig {
  /** mso_mdoc doctype, used as credentialConfigurationId and DCQL meta.doctype_value */
  docType: string;
  /** mdoc namespace the attributes below live under */
  namespace: string;
  /** Attributes requested by the verifier's DCQL query, in the namespace above */
  claims: string[];
  /** Sample credentialData issued to the issuer profile, in the namespace above */
  credentialData: Record<string, unknown>;
}

/**
 * Sample data and claim selection per credential type.
 *
 * PID mandatory attributes per ARF Annex 3.01 (PID Rulebook) v1.7: family_name,
 * given_name, birth_date, birth_place, nationality, portrait (attributes) plus
 * issuing_authority, issuing_country (metadata). `age_over_18` is not a PID
 * attribute - it was removed from the PID following CIR 2024/2977 (Rulebook v1.1) -
 * so `nationality` is requested instead as a mandatory, KYC-relevant attribute.
 */
export const CREDENTIAL_TYPES: Record<CredentialType, CredentialTypeConfig> = {
  mdl: {
    docType: MDL_DOC_TYPE,
    namespace: 'org.iso.18013.5.1',
    claims: ['family_name', 'given_name', 'birth_date'],
    credentialData: {
      family_name: 'Doe',
      given_name: 'John',
      birth_date: '1990-01-01',
      issue_date: '2024-01-01',
      expiry_date: '2029-01-01',
      issuing_country: 'US',
      issuing_authority: 'Test DMV',
      document_number: 'DL123456789',
      un_distinguishing_sign: 'USA',
    },
  },
  pid: {
    docType: PID_DOC_TYPE,
    namespace: PID_DOC_TYPE,
    claims: ['family_name', 'given_name', 'birth_date', 'nationality'],
    credentialData: {
      family_name: 'Schneider',
      given_name: 'Anna',
      birth_date: '1985-03-12',
      nationality: ['DE'],
      issuance_date: '2024-01-01',
      expiry_date: '2029-01-01',
      issuing_country: 'DE',
      issuing_authority: 'Bundesdruckerei GmbH',
    },
  },
};

/** Selected credential type, from CREDENTIAL_TYPE env var, defaulting to 'pid' */
export function getCredentialType(): CredentialType {
  const value = (process.env.CREDENTIAL_TYPE || 'pid').toLowerCase();
  if (value !== 'mdl' && value !== 'pid') {
    throw new Error(`Unsupported CREDENTIAL_TYPE '${value}'. Expected 'mdl' or 'pid'.`);
  }
  return value;
}

/**
 * DCQL credential query for the issuer profile selected by CREDENTIAL_TYPE.
 * Flows that issue from `RESOURCES.issuerProfile` must present with this query;
 * a hardcoded mDL doctype against a PID profile yields OID4VP `access_denied`.
 */
export function selectedMdocDcqlCredential(idPrefix: string) {
  const credType = getCredentialType();
  const credConfig = CREDENTIAL_TYPES[credType];
  return {
    id: `${idPrefix}_${credType}`,
    format: 'mso_mdoc' as const,
    meta: { doctype_value: credConfig.docType },
    claims: credConfig.claims.map(claim => ({ path: [credConfig.namespace, claim] })),
  };
}

// ============================================================================
// Type Definitions
// ============================================================================

/** CLI configuration from environment variables */
export interface Config {
  baseUrl: string;
  organization: string;
  tenant: string;
  email: string;
  password: string;
  port: number;
  superadminToken: string;
  /** Required by the server to call /v1/dev/* once dev-mode is enabled; see config/dev-mode-access.conf */
  devModeToken: string;
  adminEmail: string;
  adminPassword: string;
  /** Custom domain for host alias (optional) */
  hostAliasDomain?: string;
  /** Host alias service target (optional, default: {organization}.host-alias) */
  hostAliasTarget?: string;
}

/** Runtime context maintained during CLI execution */
export interface WaltContext {
  token: string;
  workdir: string;
  tenantPath: string;
  orgBaseUrl: string;
  stepCounter: number;
  
  // Admin user state
  adminUserId: string;
  adminToken: string;
  
  // Service state
  walletKeyRef: string;
  walletDid: string;
  iacaPem: string;
  docSignerPem: string;
  clientAttestationJwt: string;
  vicalVersionIdPath: string;
  
  // Run state
  offerId: string;
  sessionId: string;
  requestUrl: string;
  trustRegistrySourceId: string;
  
  // Credential status state
  issuerSessionIdWithStatus: string;
}

/** Superadmin credentials from config file */
export interface SuperadminCredentials {
  token: string;
  email: string;
  password: string;
}

export interface DevModeAccessCredentials {
  accessToken: string;
}

// ============================================================================
// URL Building Utilities
// ============================================================================

/**
 * Build base URL from configuration.
 * Handles both http:// and https:// protocols.
 * Port is omitted for HTTPS (uses default 443).
 * Port is included for HTTP if specified.
 */
export function buildBaseUrl(baseUrl: string, port: number | undefined): string {
  if (baseUrl.startsWith('https://')) {
    // HTTPS: never add explicit port, use default 443
    return new URL(baseUrl).origin;
  }
  
  if (baseUrl.startsWith('http://')) {
    // HTTP: add port if specified
    if (port && port > 0) {
      const url = new URL(baseUrl);
      url.port = String(port);
      return url.origin;
    }
    return new URL(baseUrl).origin;
  }
  
  // For bare hostnames, add protocol and optional port (defaults to http)
  const portStr = port && port > 0 ? `:${port}` : '';
  return `http://${baseUrl}${portStr}`;
}

/**
 * Build organization-scoped URL.
 * Inserts organization as subdomain.
 * Port is omitted for HTTPS (uses default 443).
 * Port is included for HTTP if specified.
 */
export function buildOrgUrl(baseUrl: string, organization: string, port: number | undefined): string {
  if (baseUrl.startsWith('https://')) {
    // HTTPS: never add explicit port, use default 443
    const url = new URL(baseUrl);
    url.hostname = `${organization}.${url.hostname}`;
    return url.origin;
  }
  
  if (baseUrl.startsWith('http://')) {
    // HTTP: add port if specified
    const url = new URL(baseUrl);
    url.hostname = `${organization}.${url.hostname}`;
    if (port && port > 0) {
      url.port = String(port);
    }
    return url.origin;
  }
  
  // For bare hostnames, add protocol and optional port (defaults to http)
  const portStr = port && port > 0 ? `:${port}` : '';
  return `http://${organization}.${baseUrl}${portStr}`;
}

// ============================================================================
// Configuration Loading
// ============================================================================

/**
 * Read superadmin credentials from config file.
 * Falls back to empty values if file doesn't exist.
 */
export function readSuperadminConfig(configDir: string): SuperadminCredentials {
  const configPath = join(configDir, 'config', 'superadmin-registration.conf');
  
  const defaults: SuperadminCredentials = {
    token: '',
    email: '',
    password: '',
  };
  
  if (!existsSync(configPath)) {
    return defaults;
  }
  
  try {
    const content = readFileSync(configPath, 'utf-8');
    
    const tokenMatch = content.match(/tokens\s*=\s*\{\s*"([^"]+)"/);
    if (tokenMatch) defaults.token = tokenMatch[1];
    
    const emailMatch = content.match(/email\s*=\s*"([^"]+)"/);
    if (emailMatch) defaults.email = emailMatch[1];
    
    const passwordMatch = content.match(/password\s*=\s*"([^"]+)"/);
    if (passwordMatch) defaults.password = passwordMatch[1];
    
    return defaults;
  } catch {
    return defaults;
  }
}

/**
 * Read the dev-mode-access token from config file.
 * Falls back to an empty value if the file doesn't exist - the server fails closed the
 * same way (refuses /v1/dev/* with 503) rather than silently allowing unauthenticated access.
 */
export function readDevModeAccessConfig(configDir: string): DevModeAccessCredentials {
  const configPath = join(configDir, 'config', 'dev-mode-access.conf');

  const defaults: DevModeAccessCredentials = { accessToken: '' };

  if (!existsSync(configPath)) {
    return defaults;
  }

  try {
    const content = readFileSync(configPath, 'utf-8');
    const match = content.match(/accessToken\s*=\s*"([^"]+)"/);
    if (match) defaults.accessToken = match[1];
    return defaults;
  } catch {
    return defaults;
  }
}

/**
 * Create configuration from environment variables.
 * @param projectRoot - Root directory of the project (for config file lookup)
 */
export function createConfig(projectRoot: string): Config {
  const superadminCreds = readSuperadminConfig(projectRoot);
  const devModeCreds = readDevModeAccessConfig(projectRoot);

  return {
    baseUrl: process.env.BASE_URL || 'enterprise.localhost',
    organization: process.env.ORGANIZATION || 'waltid',
    tenant: process.env.TENANT || `${process.env.ORGANIZATION || 'waltid'}-tenant01`,
    email: process.env.EMAIL || superadminCreds.email || '',
    password: process.env.PASSWORD || superadminCreds.password || '',
    port: process.env.PORT !== undefined && process.env.PORT !== '' 
      ? parseInt(process.env.PORT) 
      : 0,  // Default to no port (uses protocol default: 80 for HTTP, 443 for HTTPS)
    superadminToken: process.env.SUPERADMIN_TOKEN || superadminCreds.token || '',
    devModeToken: process.env.DEV_MODE_TOKEN || devModeCreds.accessToken || '',
    adminEmail: process.env.ADMIN_EMAIL || 'admin@walt.id',
    adminPassword: process.env.ADMIN_PASSWORD || 'violet meadow river lantern',
    hostAliasDomain: process.env.HOST_ALIAS_DOMAIN || undefined,
    hostAliasTarget: process.env.HOST_ALIAS_TARGET || undefined,
  };
}

/** Default host-alias API target for an organization */
export function defaultHostAliasTarget(organization: string): string {
  return `${organization}.host-alias`;
}

/** Default wallet key reference created by Wallet2 composable init */
export function defaultWalletKeyReference(tenantPath: string): string {
  return `${tenantPath}.${RESOURCES.walletKms}.${WALLET_DEFAULT_IDS.key}`;
}

/** Default wallet DID reference created by Wallet2 composable init */
export function defaultWalletDidReference(tenantPath: string): string {
  return `${tenantPath}.${RESOURCES.walletDidStore}.${WALLET_DEFAULT_IDS.did}`;
}

/**
 * Create initial context with default values.
 */
export function createInitialContext(
  config: Config,
  workdir: string,
  orgBaseUrl: string
): WaltContext {
  return {
    workdir,
    tenantPath: `${config.organization}.${config.tenant}`,
    orgBaseUrl,
    token: '',
    stepCounter: 0,
    adminUserId: '',
    adminToken: '',
    walletKeyRef: '',
    walletDid: '',
    iacaPem: '',
    docSignerPem: '',
    clientAttestationJwt: '',
    vicalVersionIdPath: '',
    offerId: '',
    sessionId: '',
    requestUrl: '',
    trustRegistrySourceId: '',
    issuerSessionIdWithStatus: '',
  };
}
