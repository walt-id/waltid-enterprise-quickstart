# walt.ts - Enterprise Stack CLI Tool

A comprehensive CLI for setting up and running use cases against the walt.id Enterprise stack. The primary use case is issuing and verifying an mDL (mobile Driver's License) credential.

## Project Structure

```
cli/
├── walt.ts                 # Entry point (thin wrapper)
├── AGENTS.md              # Guide for AI agents extending the CLI
├── src/
│   ├── index.ts           # CLI argument parsing and dispatch
│   ├── config.ts          # Configuration, constants, types
│   ├── context.ts         # CommandContext - shared state and utilities
│   ├── http/              # HTTP client with auth and logging
│   ├── commands/          # Individual commands
│   │   ├── system.ts      # System init (recreate DB, create org)
│   │   ├── run.ts         # Run commands (issue, verify, revoke)
│   │   └── setup/         # Setup commands by category
│   └── flows/             # Multi-step flows (ETSI, revocation)
├── keys/                   # Cryptographic key files
└── logs/                   # Runtime logs (gitignored)
```

## PID document signing

The default setup issues standard-namespace PID mdocs with an ETSI PID Provider certificate and includes its dedicated CA in the VICAL. Each configured issuer signing key has its own provider leaf. The mDL setup uses the ISO document signer.

The sample CA certificate and OCSP URLs use reserved example domains. Set `PID_CA_ISSUERS_URL` to the HTTP or HTTPS location of your DER CA certificate and `PID_OCSP_URL` to your OCSP responder before creating provider certificates. Re-running setup reuses stored certificates.

### Upgrading an installed PID profile

Before enabling automatic PID verification, migrate any Quickstart standard-namespace PID profile that uses the ISO document signer. Setup creates the provider certificate for each issuer key. When a profile already exists, setup reads it back and checks the signing key, the complete leaf-first PID certificate chain and the configured status list. The error includes the profile endpoint.

1. Run the corresponding tenant or issuer-variant setup to provision the provider chain and, for a status-enabled variant, its PID CWT list. Use an authorized Enterprise API token to `GET /v2/{profileTarget}/issuer-service-api/credentials/profiles`. The target is the full tenant, issuer service and profile path. The default profile is `{tenant}.issuer2.mdl-profile` even when it issues PIDs. The bank PID profile is `{tenant}.issuer2.pid`.
2. Start with the complete GET response. Keep its credential configuration, claims, mappings, signing key and other settings. For the profile's actual KMS key, read the PEM for `pid-provider-{keyId}` and `pid-provider-ca` from `GET /v1/{tenant}.x509-store.{certificateId}/x509-store-api/certificates`. Set `x5Chain` to those PEMs in leaf-first order, using a `pem-encoded-x509-certificate-descriptor` with `pemEncodedCertificate` for each. If the profile uses the old Quickstart CWT list, change its `credentialStatus.statusCredentialConfig` to the matching list ending in `-pid` for that key. Preserve the other status settings and keep the old list published for previously issued credentials.
3. `PUT` the edited profile to the same URL, then `GET` it again and rerun setup to confirm the stored signer, issuing CA and status list. Issue and present a fresh PID before rolling out the verifier default. Reissue affected PIDs already held in wallets. Their issuer signatures still carry the original certificate.


## Quick Start

```bash
npm install

# First time: recreate DB, create superadmin/org/admin, run full setup + primary use case
npx tsx walt.ts --recreate

# Subsequent runs: re-run setup + primary use case without recreating the DB
npx tsx walt.ts
```

## Commands Reference

### System Commands

| Command | Description |
|---------|-------------|
| `--recreate` | Recreate DB, create superadmin/org/admin, run full setup + primary use case |
| `--setup-recreate` | Run system initialization only (recreate DB, create superadmin/org/admin) |
| `--setup-create-superadmin` | Create superadmin account |
| `--setup-create-organization` | Create organization |
| `--setup-create-admin-role` | Check/report admin role (auto-created with org) |
| `--setup-create-admin-account` | Create admin user account and assign role |
| `--setup-bank-tenant` | Set up bank-tenant for bank demo|

### Setup Commands

These commands create resources in the enterprise stack. Run them in order, or use `--setup-all`.

| Command | Description |
|---------|-------------|
| `--setup-all` | Run all setup commands in sequence |
| `--setup-login` | Login to the enterprise stack (uses admin credentials by default) |
| `--setup-login-superadmin` | Login as superadmin |
| `--setup-create-tenant` | Create tenant |
| `--setup-create-wallet` | Create/initialize wallet service |
| `--setup-create-verifier2` | Create verifier2 service |
| `--setup-create-services` | Create KMS, X509 Service, X509 Store |
| `--setup-link-x509-dependencies` | Link X509 service dependencies |
| `--setup-import-keys` | Import cryptographic keys (IACA, issuer, attester, VICAL) |
| `--setup-create-iaca-certificate` | Create IACA root certificate |
| `--setup-create-document-signer-certificate` | Create document signer certificate |
| `--setup-store-vical-signer-certificate` | Store VICAL signer certificate |
| `--setup-create-vical-service` | Create VICAL service |
| `--setup-publish-vical` | Publish VICAL with IACA certificate |
| `--setup-create-client-attester` | Create client attester service |
| `--setup-create-credential-status-service` | Create credential status service |
| `--setup-create-status-configuration` | Create TokenStatusList CWT configuration |
| `--setup-create-issuer2` | Create issuer2 with client attestation |
| `--setup-link-issuer-to-credential-status` | Link credential status service to issuer |
| `--setup-create-issuer-profile` | Create issuer credential profile (mDL) |
| `--setup-link-wallet-to-attester` | Link wallet to client attester |
| `--setup-obtain-wallet-attestation` | Obtain wallet client attestation |

### Additional Setup Commands

| Command | Description |
|---------|-------------|
| `--setup-create-trust-registry` | Create trust registry service |
| `--setup-etsi-trust-registry` | Complete ETSI trust registry setup (lists, IACA JAR pin, RP LoTE, Wallet2 link) |
| `--setup-import-trust-list <file>` | Import trust list from file (TSL XML, LoTE JSON) |
| `--clear-wallet-credentials` | Clear all credentials from wallet (useful between flows) |

### Run Commands

These commands execute use cases (issue/verify credentials). Assumes setup is complete.

| Command | Description |
|---------|-------------|
| `--run-all` | Run primary use case |
| `--run-create-credential-offer` | Create credential offer (without status tracking) |
| `--run-create-credential-offer-with-status` | Create credential offer with status tracking enabled |
| `--run-wallet-receive-credential` | Wallet receives credential via pre-authorized flow |
| `--run-create-verification-session` | Create verifier2 verification session (signature + vical policies) |
| `--run-create-verification-session-with-status` | Create verifier2 verification session (signature + vical + status policies) |
| `--run-create-verification-session-status-only` | Create verifier2 verification session (signature + status only, no vical) |
| `--run-wallet-present` | Wallet presents credential |
| `--run-assert-final-status` | Assert final verification status is SUCCESSFUL |
| `--run-assert-final-status-failed` | Assert final verification status is FAILED |

### Credential Revocation Commands

These commands manage credential status and revocation.

| Command | Description |
|---------|-------------|
| `--run-revoke-credential` | Revoke credential (set status to INVALID/0x1) |
| `--run-unrevoke-credential` | Unrevoke credential (reset status to VALID/0x0) |
| `--run-update-credential-status <status>` | Update credential status to specified value (e.g., 0x0, 0x1) |

### Flow Commands

| Command | Description |
|---------|-------------|
| `--flow-etsi-trust-lists` | Run ETSI trust lists verification flow (see below) |
| `--flow-trust-list-assurance` | Test certificate paths, signed LoTE, and verifier integration |
| `--flow-wallet-provider-trust` | Issue only to wallets whose provider is on the trust list (see below) |
| `--flow-wallet-issuer-trust` | A wallet that stores credentials only from issuers on the trust list (see below) |
| `--flow-credential-revocation` | Run credential revocation flow (see below) |

#### ETSI Trust Lists Flow (`--flow-etsi-trust-lists`)

Demonstrates trust list verification using the Enterprise Trust Registry Service. **This flow is self-contained** - it clears existing credentials and issues its own credential. Presentation uses a signed OpenID4VP Request Object and an encrypted response. Wallet2 authenticates the JAR by chaining the request-signing leaf (in `x5c`) to the IACA pinned on Wallet2 as `requestObjectX509Trust.x509TrustAnchorsPem`. The RP LoTE still lists that leaf as a relying party so issuer and verifier are distinct trust-list entities.

Unsigned Verifier2 services omit `clientId` so ordinary sessions bind as `redirect_uri:<response_uri>`. This flow sets an explicit `x509_hash` client id on the signed session.

**Prerequisites:**
Run `--setup-etsi-trust-registry` once to set up the trust registry, import trust lists, issue the verifier request-signing certificate, pin the IACA on Wallet2, and load the RP LoTE.

**Flow Steps:**
1. Clear existing credentials from wallet
2. **Issue a fresh credential** for this flow
3. Create a signed, encrypted verification session with policies: `signature`, `vical`, `etsi-trust-list`
4. Present credential using `fullAuthorizationRequestUrl` (compact JAR)
5. Verify result

**Trust Registry Setup (one-time):**
The `--setup-etsi-trust-registry` command performs:
- Create trust registry service
- Link Verifier2 to Trust Registry
- Import the Austrian, German and Italian national TSLs and the EU LoTL
- Load local IACA certificate into trust registry (PID providers list)
- Generate a verifier request-signing key and IACA-issued leaf with `clientAuth`
- Pin the IACA on Wallet2 (`requestObjectX509Trust.x509TrustAnchorsPem`) so `x509_hash` PKIX can chain the leaf
- Load the verifier request-signing leaf under an access-certificate-provider LoTE (`EUWRPACProvidersList`) - not as a JAR CA
- Link Wallet2 to Trust Registry
- List trust sources with authenticity states

**Upgrading an existing sample verifier:**
Setup reuses accepted sources, so rerunning it does not replace an older `journey-rp-local` fixture.
Reload that source under the same ID with the new `EUWRPACProvidersList` content before rerunning setup.
Refreshing the old `EUWRPRCProvidersList` content classifies the verifier as a registrar, even if its certificate is unchanged.

**Authenticity States:**
- ✅ `AUTHENTICATED` - signature integrity and independently trusted signer established
- ✅ `INTEGRITY_VERIFIED` - signature integrity established; signer trust not evaluated
- ⚠️ `UNVERIFIED` - intentionally unsigned source or verification explicitly disabled
- ❌ `FAILED` - signature or signer validation failed

**Usage:**
```bash
# One-time setup
npx tsx walt.ts --setup-all  # Base setup
npx tsx walt.ts --setup-etsi-trust-registry  # ETSI-specific setup

# Run flow (can be run multiple times)
npx tsx walt.ts --flow-etsi-trust-lists
```

#### Trust List Assurance (`--flow-trust-list-assurance`)

This flow provides focused acceptance coverage for the Trust Registry chain-resolution and signed-LoTE changes:

1. Load or reuse a LoTE source containing the full IACA/root certificate.
2. Resolve the document signer as a leaf-only chain and require `CERTIFICATE_PATH` evidence.
3. Confirm that an unrelated certificate returns `NOT_TRUSTED`.
4. Optionally validate compact-JWS LoTE content with an explicit signer pin and confirm that the same source is rejected without signer trust.
5. Issue from the existing `mdl-profile` with a leaf-only `runtimeOverrides.x5Chain` (document signer only; IACA omitted).
6. Present and verify that credential through Verifier2's linked Trust Registry.
7. Assert the `etsi-trust-list` policy result and matched trust source, not only the final session status.

**Prerequisites:**

```bash
npx tsx walt.ts --setup-all
```

**Chain-resolution and Verifier2 test:**

```bash
npx tsx walt.ts --flow-trust-list-assurance
```

**Include signed LoTE validation:**

```bash
export TRUST_LIST_SIGNED_LOTE_FILE=/path/to/issuer-lote.json.jws
export TRUST_LIST_SIGNER_CERT_FILE=/path/to/lote-signer.pem
npx tsx walt.ts --flow-trust-list-assurance
```

The signer certificate must normally come from an independent trusted source. For a functional test of JWS mechanics only, explicitly set:

```bash
export TRUST_LIST_ALLOW_EMBEDDED_SIGNER_TEST_PIN=true
```

The flow writes every request, response, trust decision, and final Verifier2 session to its timestamped directory under `cli/logs/`.

#### Wallet Provider Trust Flow (`--flow-wallet-provider-trust`)

Shows the Issuer2 `x509-trust-registry` attestation verification method. The issuer accepts the wallet instance attestation (token request) and the key attestation (credential request) only if the Trust Registry linked to the issuer lists the wallet provider's certificate chain as `WALLET_PROVIDER`, from a fresh list signed by a list operator it trusts.

The flow creates its own wallet, wallet provider, issuer and trust registry, named after one run id. It reuses the tenant's issuer signing key and document signer certificate, so run `--setup-all` first. The issuer configuration never changes between the three acts:

1. The Wallet Providers List names another provider: the issuer refuses the wallet (`invalid_client`).
2. The list operator publishes a new signed version that adds the provider CA: the wallet receives the PID.
3. The provider is removed from the list: the issuer refuses the wallet again.

The flow fails if any act ends differently or the registry rejects a list. Quickstart v1.3.0 called it `--demo-wallet-provider-trust`; that name still works.

**Usage:**
```bash
npx tsx walt.ts --setup-all  # once
npx tsx walt.ts --flow-wallet-provider-trust
```

#### Wallet Issuer Trust Flow (`--flow-wallet-issuer-trust`)

Shows Wallet2 `issuanceTrust`. The wallet stores a received credential only if the Trust Registry linked to the wallet lists the credential's signer for the role its type needs: `PID_PROVIDER` for an EUDI PID, `ATTESTATION_PROVIDER` for every other credential. A refused credential leaves nothing in the wallet. It needs an Enterprise Stack version with `issuanceTrust`; on an older one the flow stops when it enables the setting, after act 1.

The flow creates its own wallet, issuers and trust registry, named after one run id. It reuses the tenant's issuer signing key, document signer certificate and IACA, so run `--setup-all` first. The lists are signed and loaded with `REQUIRE_AUTHENTICATED`, and the wallet sets `requireAuthenticatedSource`:

| Act | Setup | Expected |
|-----|-------|----------|
| 1 | Issuance trust off (default) | `200`, stored |
| 2 | Enabled, no registry linked | `502`, `ISSUER_TRUST_UNAVAILABLE` |
| 3 | The PID Providers List names another provider | `422`, `ISSUER_NOT_TRUSTED` |
| 4 | The issuer is listed only as an attestation provider | `422`, `ISSUER_NOT_TRUSTED` |
| 5 | The issuer CA is on the PID Providers List | `200`, stored |
| 6 | An impostor sends the listed certificate but signs with its own key | `422`, `ISSUER_NOT_TRUSTED` |
| 7 | The issuer is taken off the PID Providers List | `422`, `ISSUER_NOT_TRUSTED` |

The flow fails if any act ends with another status, reason, registry decision or number of stored credentials, or if the registry rejects a list. If the issuer's token endpoint is rate limited (`issuer2_token_endpoint` in `config/rate-limit.conf`), it waits a minute and tries once more.

**Usage:**
```bash
npx tsx walt.ts --setup-all  # once
npx tsx walt.ts --flow-wallet-issuer-trust
```

#### Credential Revocation Flow (`--flow-credential-revocation`)

Demonstrates the complete credential revocation lifecycle using TokenStatusList CWT. **This flow is self-contained** and can be run independently - it clears existing credentials and issues its own credential with status tracking.

**Steps:**
1. Clear existing credentials from wallet
2. **Issue credential with status tracking** enabled (TokenStatusList CWT)
3. Verify credential successfully (status: VALID/0x0)
4. Revoke the credential (set status to INVALID/0x1)
5. Verify credential fails due to revoked status
6. Unrevoke the credential (reset status to VALID/0x0)
7. Verify credential succeeds again

**Status Values:**
- `0x0` - VALID (credential is active and valid)
- `0x1` - INVALID (credential is revoked)

**Verification Policies:**
- Uses **status policy only** (no VICAL) for faster, focused testing

**Usage:**
```bash
# Can run independently - does not require prior setup
npx tsx walt.ts --setup-all  # Initial setup (only needed once)
npx tsx walt.ts --flow-credential-revocation
```

### Other Commands

| Command | Description |
|---------|-------------|
| `--help`, `-h` | Show help message |

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `BASE_URL` | `enterprise.localhost` | Enterprise stack base URL |
| `PORT` | _(unset)_ | Port number. Unset uses the protocol default (80 for HTTP, i.e. Caddy in the docker-compose stack); use `7500` to reach the API directly |
| `ORGANIZATION` | `waltid` | Organization ID |
| `TENANT` | `<organization>-tenant01` | Tenant ID |
| `EMAIL` | (from conf) | Superadmin email |
| `PASSWORD` | (from conf) | Superadmin password |
| `ADMIN_EMAIL` | `admin@walt.id` | Admin user email (used for regular operations) |
| `ADMIN_PASSWORD` | `violet meadow river lantern` | Admin user password |
| `SUPERADMIN_TOKEN` | (from conf) | Superadmin registration token |

Superadmin credentials are read from `config/superadmin-registration.conf` by default.

## Usage Examples

### Fresh Start
```bash
# Recreate DB and run everything
npx tsx walt.ts --recreate

# Or step by step:
npx tsx walt.ts --setup-recreate     # Recreate DB + create admin user
npx tsx walt.ts --setup-all          # Setup all services (logs in as admin)
npx tsx walt.ts --run-all            # Run primary use case
```

### Testing Individual Commands
```bash
# After --setup-recreate, run setup commands one by one:
npx tsx walt.ts --setup-login           # Login as admin (default)
npx tsx walt.ts --setup-login-superadmin # Or login as superadmin
npx tsx walt.ts --setup-create-tenant
npx tsx walt.ts --setup-create-wallet
npx tsx walt.ts --setup-create-verifier2
npx tsx walt.ts --setup-create-services
npx tsx walt.ts --setup-link-x509-dependencies
npx tsx walt.ts --setup-import-keys
npx tsx walt.ts --setup-create-iaca-certificate
npx tsx walt.ts --setup-create-document-signer-certificate
npx tsx walt.ts --setup-store-vical-signer-certificate
npx tsx walt.ts --setup-create-vical-service
npx tsx walt.ts --setup-publish-vical
npx tsx walt.ts --setup-create-client-attester
npx tsx walt.ts --setup-create-credential-status-service
npx tsx walt.ts --setup-create-status-configuration
npx tsx walt.ts --setup-create-issuer2
npx tsx walt.ts --setup-link-issuer-to-credential-status
npx tsx walt.ts --setup-create-issuer-profile
npx tsx walt.ts --setup-link-wallet-to-attester
npx tsx walt.ts --setup-obtain-wallet-attestation

# Then run use case commands:
npx tsx walt.ts --run-create-credential-offer
npx tsx walt.ts --run-wallet-receive-credential
npx tsx walt.ts --run-create-verification-session
npx tsx walt.ts --run-wallet-present
npx tsx walt.ts --run-assert-final-status
```

### Testing Credential Revocation
```bash
# After setup, test revocation flow step by step:
npx tsx walt.ts --run-create-credential-offer-with-status
npx tsx walt.ts --run-wallet-receive-credential
npx tsx walt.ts --run-create-verification-session-with-status
npx tsx walt.ts --run-wallet-present
npx tsx walt.ts --run-assert-final-status

# Revoke the credential
npx tsx walt.ts --run-revoke-credential

# Verify it fails
npx tsx walt.ts --run-create-verification-session-with-status
npx tsx walt.ts --run-wallet-present
npx tsx walt.ts --run-assert-final-status-failed

# Unrevoke the credential
npx tsx walt.ts --run-unrevoke-credential

# Verify it succeeds again
npx tsx walt.ts --run-create-verification-session-with-status
npx tsx walt.ts --run-wallet-present
npx tsx walt.ts --run-assert-final-status
```

### Different Organization/Tenant
```bash
ORGANIZATION=myorg TENANT=myorg-prod npx tsx walt.ts
```

### Custom Admin Credentials
```bash
ADMIN_EMAIL=my-admin@example.com ADMIN_PASSWORD=secret123 npx tsx walt.ts --recreate
```

### Remote Deployment (HTTPS)
```bash
export BASE_URL=https://enterprise.test.waltid.cloud
export ORGANIZATION=waltid-cli
# Note: PORT is auto-omitted for HTTPS URLs

npx tsx walt.ts --setup-all
```

### Import Trust List
```bash
npx tsx walt.ts --setup-create-trust-registry
npx tsx walt.ts --setup-import-trust-list /path/to/trust_list.xml
```

## Authentication Flow

The script uses a two-tier authentication system:

1. **Superadmin** (`EMAIL`/`PASSWORD`): Used for system initialization
   - Credentials read from `config/superadmin-registration.conf`
   - Database recreation
   - Organization creation
   - Admin user creation

2. **Admin User** (`ADMIN_EMAIL`/`ADMIN_PASSWORD`): Used for regular operations
   - Creating tenants, services, credentials
   - All `--setup-*` and `--run-*` commands

The `--setup-recreate` command automatically creates both the superadmin and admin user.

## Flow Isolation

**Important**: Each flow (`--flow-etsi-trust-lists`, `--flow-credential-revocation`) is now **self-contained** and focuses on credential issuance and verification:

### Flow Behavior
- Flows automatically **clear existing credentials** from the wallet before starting
- Each flow **issues its own credential** with the appropriate configuration
- Flows can be run multiple times without interference
- Flows handle only the credential lifecycle (issue → verify)

### Setup vs Flow Separation
- **One-time setup commands**: Configure services, trust registries, and dependencies
  - `--setup-all`: Base infrastructure
  - `--setup-etsi-trust-registry`: ETSI-specific trust lists and registry
- **Repeatable flow commands**: Issue credentials and test verification
  - `--flow-credential-revocation`: Test status lifecycle
  - `--flow-etsi-trust-lists`: Test trust list verification

This ensures:
- ✅ Predictable credential selection during presentation
- ✅ Clean testing environment for each flow
- ✅ Flows can run in any order
- ✅ No LIFO/random credential selection issues
- ✅ Clear separation between setup and testing

**Example workflow:**
```bash
# Initial setup (once)
npx tsx walt.ts --setup-all
npx tsx walt.ts --setup-etsi-trust-registry  # For ETSI flow

# Run flows independently in any order (multiple times)
npx tsx walt.ts --flow-credential-revocation
npx tsx walt.ts --flow-etsi-trust-lists
npx tsx walt.ts --flow-credential-revocation  # Can run again

# Manually clear credentials if needed
npx tsx walt.ts --clear-wallet-credentials
```

## Output

Logs are saved to `walt-log-<date>-<time>-<count>/` directories (e.g., `walt-log-2026-05-07-14-30-15-001/`):
- **Request files**: Step-numbered JSON files with full HTTP details including method, endpoint, headers, and body (e.g., `001-login-request.json`)
- **Response files**: Step-numbered JSON files with status code, status text, and response body (e.g., `001-login-response.json`)
- **Combined HTTP log**: `walt-http-log.json` with all HTTP traffic. Authorization headers and the private members of imported JWKs are redacted

Example request file format:
```json
{
  "timestamp": "2026-05-07T14:30:15.123Z",
  "method": "POST",
  "endpoint": "/auth/account/emailpass",
  "headers": {
    "Content-Type": "application/json",
    "Authorization": "Bearer [REDACTED]"
  },
  "body": {
    "email": "admin@walt.id",
    "password": "..."
  }
}
```

## Idempotency

The script is tolerant to already-provisioned resources:
- Existing resources show `[SKIP]` instead of failing
- Safe to run multiple times
- Use `--recreate` to start completely fresh

## Prerequisites

- Node.js 18+
- Enterprise stack running at configured URL
- Superadmin credentials in `config/superadmin-registration.conf`

## Extending the CLI

See [AGENTS.md](../AGENTS.md) for detailed guidance on:
- Adding new setup commands
- Adding new run commands
- Creating new flows
- API patterns and conventions
