# Enterprise CLI Tool

The purpose of this tool is to help new customers understand how the setup works for the Enterprise stack. It also contains commands for running common flows or flows which are related to some of our white label demos, which are available [here](https://github.com/walt-id/waltid-enterprise-examples).


## Getting Started

There are a number of environment variable files which can be created. You will find examples for each one within the repository.

You can utilise the default values for your first run, then customise later on based on your needs.

Run the enterprise stack locally, using the guide found [here](../README.md). Once it is up and running, you can start using the CLI in this directory by running :

```bash
npm install
```

```bash
npx tsx walt.ts
```
By default the CLI talks to `http://enterprise.localhost` (port 80), which is Caddy in the docker-compose stack. If you run the API without Caddy, set `PORT=7500`, either in `walt.env` or directly as an environment variable.

To use another organisation, set `ORGANIZATION` (e.g. `ORGANIZATION=your-org npx tsx walt.ts --recreate`). Add a matching `your-org.enterprise.localhost` alias to the `caddy` service in `docker-compose.yml` first, see [Using custom organisation names](../README.md#using-custom-organisation-names).

At any point, you can recreate this initial setup (by resetting the database):

```bash
npx tsx walt.ts --recreate
```


This will run the full setup and primary use case (issue and verify a **PID (`eu.europa.ec.eudi.pid.1`)** credential by default) to ensure the setup succeeded. Set `CREDENTIAL_TYPE=mdl` to
run the **mDL (`org.iso.18013.5.1.mDL`)** flow instead, e.g. 

```bash
CREDENTIAL_TYPE=mdl npx tsx walt.ts --recreate
```

At any point, you can recreate this initial setup by running

```bash
npx tsx walt.ts --recreate
```
This will recreate the database and run the full setup from scratch.

## Flows Available

We currently have the following flows. Issue and present use the same `CREDENTIAL_TYPE` as setup
(PID by default, or mDL when `CREDENTIAL_TYPE=mdl`).

### ETSI Trust Lists Flow

This flow demonstrates trust list verification using the Enterprise Trust Registry Service. It issues and presents the selected credential against `etsi-trust-list`, using a signed OpenID4VP Request Object and encrypted response. Wallet2 authenticates the JAR by chaining the request-signing leaf to the IACA pinned on Wallet2. The RP LoTE lists that leaf as a relying party; the IACA stays a PID/mDL issuer. Unsigned Verifier2 services omit `clientId` so they bind as `redirect_uri`.

```bash
npx tsx walt.ts --flow-etsi-trust-lists
```

### Trust List Assurance Flow

This flow verifies registry-owned certificate path construction with an mdoc that omits its IACA/root, rejects an unrelated certificate, and verifies the same leaf-only credential through Verifier2's linked Trust Registry.

```bash
# Requires the normal base and ETSI Trust Registry setup
npx tsx walt.ts --setup-all
npx tsx walt.ts --flow-trust-list-assurance
```

To also validate compact-JWS LoTE loading, configure a signed artifact and its independently trusted signer certificate:

```bash
TRUST_LIST_SIGNED_LOTE_FILE=/path/to/list.json.jws \
TRUST_LIST_SIGNER_CERT_FILE=/path/to/source-signer.pem \
npx tsx walt.ts --flow-trust-list-assurance
```

For a local mechanics-only test, `TRUST_LIST_ALLOW_EMBEDDED_SIGNER_TEST_PIN=true` explicitly pins `x5c[0]`. This is intentionally opt-in because an embedded certificate is not independent signer trust.

### Credential Revocation Flow

This flow demonstrates the complete credential revocation lifecycle using TokenStatusList CWT. It will issue a credential with status tracking enabled, verify the credential, revoke the credential, and unrevoke the credential.

```bash
npx tsx walt.ts --flow-credential-revocation
```

### Bank Tenant Setup

This setup will create a separate tenant within the enterprise stack (bank-tenant), which is used for the bank demo found [here](https://github.com/walt-id/waltid-enterprise-examples/tree/main/waltid-bank-demo).

For this flow, you will need to configure the bank-tenant.env file with the correct values. You can find an example of the bank-tenant.env file [here](bank-tenant.env.example). These will need to align with the environment variables used in the bank demo. The examples in both repositories currently match, but beware if you make any updates!

```bash
npx tsx walt.ts --setup-bank-tenant
```

### Government Services Setup

This setup will create a separate tenant within the enterprise stack (gov-central), which is used for the government services demo found [here](https://github.com/walt-id/waltid-enterprise-examples/tree/main/waltid-gov-serice).

For this flow, you will need to configure the gov-services.env file with the correct values. You can find an example of the gov-services.env file [here](gov-services.env.example). These will need to align with the environment variables used in the government services demo. The examples in both repositories currently match, but beware if you make any updates!

```bash
npx tsx walt.ts --setup-gov-services
```

### EUDI WRPC Flow

This flow registers a Wallet Relying Party on the public EUDI registrar and downloads
the WRPAC / WRPRC. `--setup-eudi-demo` is the Service_Provider (verifier) path and
creates a verifier2 service. The issuer entitlements are separate commands: they
still mint certificates, but they skip verifier2.

```bash
npx tsx walt.ts --setup-eudi-demo
npx tsx walt.ts --setup-eudi-pid-provider
npx tsx walt.ts --setup-eudi-eaa-provider
```

Certificates are written under `cli/certs/` as `eudi-rp-*`, `eudi-pid-provider-*`,
and `eudi-eaa-provider-*`. Registering as PID_Provider or Non_Q_EAA_Provider does
not by itself make the EUDI reference wallet accept credentials from this issuer.

### Issuer Variants

Sets up the same issuance in several issuer configurations, so you can compare them. Run it
after `--setup-all`. It creates one issuer profile per variant in `ISSUER_VARIANTS`.
A variant is a format (`mdoc`, `sdjwt`, `w3c`) plus any of these toggles:

- `+status`: each issued credential gets a status list entry
- `+kms`: an AWS KMS key signs the access token, the credential, its status list and
  the signed metadata, instead of the software key
- `+signed`: the issuer publishes signed metadata
- `+encrypted`: the issuer advertises credential encryption (ECDH-ES with A128GCM).
  Wallet2 then encrypts the credential request and asks for an encrypted response.
  The issuer decrypts with a software P-256 key, `credential-encryption-key`, even in a
  `+kms` variant, because an AWS KMS key cannot do the key agreement this needs.

```bash
ISSUER_VARIANTS="mdoc, sdjwt+status, w3c+kms+signed, mdoc+encrypted" \
  npx tsx walt.ts --setup-issuer-variants
```

Each variant lives on an issuer chosen by its signing key and metadata signing
(`issuer2-software`, `issuer2-aws-kms`, `issuer2-software-signed-metadata`,
`issuer2-aws-kms-signed-metadata`), with `-encrypted` added for `+encrypted`
(for example `issuer2-software-encrypted`), in a profile named after its format and status
(for example `sdjwt-status`). The targets are written to `issuer-variants.tsv` as
`<variant> <format> <issuer target>`, one line per variant.

SD-JWT profiles carry an x5c chain of the variant's document signer and the CLI IACA, as mdoc
profiles do with `CREDENTIAL_TYPE=mdl`. PID mdoc profiles carry the PID provider chain. The SD-JWT
token status list is signed with the same document signer, so Verifier2 accepts its status.
Earlier versions created SD-JWT profiles without a chain. On rerun, setup checks an existing
status-enabled SD-JWT profile's chain, signing key and status list, and stops with repair steps if
they differ.

`+kms` also needs `AWS_KMS_ACCESS_KEY_ID`, `AWS_KMS_SECRET_ACCESS_KEY` and
`AWS_KMS_REGION`. The AWS key ID is recorded in `aws-kms-keys.json`. The CLI's HTTP log
in `cli/logs` contains these credentials, so treat it as secret.

Status lists are stored in the enterprise database by default. Every API replica serves the same list from `/fetch`, including after a restart.
Set `CREDENTIAL_STATUS_S3_BUCKET` and `CREDENTIAL_STATUS_S3_REGION` before `--setup-all` to publish to S3 instead, and optionally
`CREDENTIAL_STATUS_S3_ACCESS_KEY_ID` and `CREDENTIAL_STATUS_S3_SECRET_KEY`.

To schedule deletion of the AWS key, run the command below. AWS keeps a deleted key
for at least 7 days.

```bash
npx tsx walt.ts --teardown-issuer-variants
```

### Verifier Variants

Sets up the same presentation in several verifier configurations, so you can compare them.
Run it after `--setup-all`. It writes one verification session request per variant in
`VERIFIER_VARIANTS`. A variant is a format (`mdoc`, `sdjwt`, `w3c`) plus any of these toggles:

- `+status`: the verifier checks the credential's status list entry
- `+trust`: the verifier checks the issuer against the trust registry (`etsi-trust-list`)
- `+signed`: the authorization request is a signed request object (`x509_hash` client ID)
- `+encrypted`: the wallet encrypts its response (`direct_post.jwt`)
- `+kms`: an AWS KMS key signs the request object instead of the software key; needs `+signed`
- `+portrait`: mdoc only; the query also asks for a 15 KB portrait

Every variant also verifies the issuer signature.

```bash
VERIFIER_VARIANTS="mdoc, sdjwt+status+trust, w3c+signed+encrypted+kms" \
  npx tsx walt.ts --setup-verifier-variants
```

The command replaces the wallet's credentials with one per format the variants use. Each
credential carries a status list entry and an x5c chain to the CLI IACA, so `+status` and
`+trust` work for every format. The SD-JWT and W3C credentials come from their own issuer,
`issuer2-verifier-credentials`.

Each session request is written to `verifier-variants/<variant>.json`. The variants are listed in
`verifier-variants.tsv` as `<variant> <format> <session request file>`, one line per variant. To
use a request, post the file as-is to
`/v2/<tenant>.verifier2/verifier-service-api/verification-session/create`.

`+kms` needs the same `AWS_KMS_*` variables as the issuer variants, and records its key in the
same `aws-kms-keys.json`. To schedule deletion of the AWS key:

```bash
npx tsx walt.ts --teardown-verifier-variants
```


## Advanced Usage

You can also run specific setup commands by running. Check the [docs folder](docs) for the full set of commands.

```bash
npx tsx walt.ts --setup-<command>
```

If you are running the enterprise stack locally with a tunnel (e.g. ngrok), you can set the `HOST_ALIAS_DOMAIN` environment variable to the domain of the tunnel. This will be used to create the host alias for the enterprise stack.

```bash
HOST_ALIAS_DOMAIN=probable-boxer-proven.ngrok-free.app
```

This will create a host alias for the enterprise stack at `probable-boxer-proven.ngrok-free.app`.

This will allow you to use different public URLs for the enterprise stack which are accessible over the internet, making it easier to test the enterprise stack in a real-world scenario.


## Self-Signed Certificates (Remote Systems)

When connecting to remote systems with self-signed certificates, you'll get:
```
Error code: DEPTH_ZERO_SELF_SIGNED_CERT
```

### Solution 1: Use the insecure wrapper (quick)
```bash
ADMIN_EMAIL=admin@example.com \
ADMIN_PASSWORD='violet meadow river lantern' \
BASE_URL=https://your-remote-system.example.com \
./walt-insecure.sh --setup-all
```

### Solution 2: Set environment variable
```bash
export NODE_TLS_REJECT_UNAUTHORIZED=0
ADMIN_EMAIL=admin@example.com \
ADMIN_PASSWORD='violet meadow river lantern' \
BASE_URL=https://your-remote-system.example.com \
npx tsx walt.ts --setup-all
```

### Solution 3: Install the CA certificate (production)
```bash
# Download the CA certificate
curl -k https://your-remote-system.example.com/ca.crt > ca.crt

# Install it (Ubuntu/Debian)
sudo cp ca.crt /usr/local/share/ca-certificates/
sudo update-ca-certificates

# Now Node.js will trust it
npx tsx walt.ts --setup-all
```

**⚠️ Warning:** `NODE_TLS_REJECT_UNAUTHORIZED=0` disables certificate validation and should only be used for testing/development systems with self-signed certificates.

## SCA/PID setup and flows

See [the SCA/PID guide](docs/sca-pid.md) for the explicit setup and scoped flow commands, registered trust inputs, callback behavior and deployment prerequisites.
