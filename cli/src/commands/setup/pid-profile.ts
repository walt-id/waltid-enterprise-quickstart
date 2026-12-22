import { CommandContext } from '../../context.js';
import { certificatePemToDerBase64, extractCertificatePem } from './keys.js';

type Certificate = string | { pemEncodedCertificate?: string; storedCertificateId?: string };
type Status = { statusCredentialConfig: string };
export interface InstalledProfile {
  issuerKeyId: string;
  credentialConfigurationId: string;
  x5Chain?: Certificate[];
  credentialStatus?: Status | Status[];
}

/** The PEM of an installed x5Chain entry, read from the certificate store for a reference; undefined if missing. */
export async function resolveCertificatePem(ctx: CommandContext, certificate: Certificate | undefined): Promise<string | undefined> {
  if (typeof certificate === 'object' && certificate?.storedCertificateId) {
    const path = `/v1/${encodeURIComponent(certificate.storedCertificateId)}/x509-store-api/certificates`;
    const stored = await ctx.orgClient.get(path, { allow: [404] });
    return extractCertificatePem(stored.data);
  }
  return typeof certificate === 'string' ? certificate : certificate?.pemEncodedCertificate;
}

/** Whether a PEM is the same certificate as the expected one. */
export function sameCertificate(pem: string | undefined, expected: string): boolean {
  return !!pem && certificatePemToDerBase64(pem) === certificatePemToDerBase64(expected);
}

/** Whether an installed profile's x5Chain holds exactly the expected certificates, leaf first. */
export async function matchesCertificateChain(
  ctx: CommandContext,
  installed: Certificate[] | undefined,
  expected: readonly string[],
): Promise<boolean> {
  if (installed?.length !== expected.length) return false;
  for (const [index, certificate] of installed.entries()) {
    if (!sameCertificate(await resolveCertificatePem(ctx, certificate), expected[index])) return false;
  }
  return true;
}

/** Check the installed profile after a create conflict, leaving operator settings intact. */
export async function verifyInstalledPidProfile(
  ctx: CommandContext,
  target: string,
  expected: { issuerKeyId: string; credentialConfigurationId: string; chain: readonly [string, string]; statusList?: string },
): Promise<void> {
  const path = `/v2/${target}/issuer-service-api/credentials/profiles`;
  const { data } = await ctx.orgClient.get<InstalledProfile>(path);
  const differences: string[] = [];
  if (data.credentialConfigurationId !== expected.credentialConfigurationId) differences.push('credentialConfigurationId');
  if (data.issuerKeyId !== expected.issuerKeyId) differences.push('issuerKeyId');
  if (!await matchesCertificateChain(ctx, data.x5Chain, expected.chain)) differences.push('x5Chain signer or issuing CA');
  const statuses = [data.credentialStatus ?? []].flat();
  if (expected.statusList && !statuses.some(status => status.statusCredentialConfig === expected.statusList)) {
    differences.push(`credentialStatus (expected ${expected.statusList})`);
  }
  if (statuses.some(status => /\.token-status-list-cwt(?:-aws-kms)?$/.test(status.statusCredentialConfig))) {
    differences.push('credentialStatus still uses the ISO-signed list');
  }
  if (differences.length) {
    throw new Error(`Installed PID profile ${target} differs in ${differences.join(', ')}. ` +
      `GET and PUT ${path} as described in cli/docs/USAGE.md#upgrading-an-installed-pid-profile.`);
  }
}
