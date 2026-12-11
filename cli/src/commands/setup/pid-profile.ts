import { CommandContext } from '../../context.js';
import { certificatePemToDerBase64, extractCertificatePem } from './keys.js';

type Certificate = string | { pemEncodedCertificate?: string; storedCertificateId?: string };
type Status = { statusCredentialConfig: string };
interface InstalledProfile {
  issuerKeyId: string;
  credentialConfigurationId: string;
  x5Chain?: Certificate[];
  credentialStatus?: Status | Status[];
}

/** Check the effective signer after a create conflict, leaving operator settings intact. */
export async function verifyInstalledPidProfile(
  ctx: CommandContext,
  target: string,
  expected: { issuerKeyId: string; credentialConfigurationId: string; leaf: string; statusList?: string },
): Promise<void> {
  const path = `/v2/${target}/issuer-service-api/credentials/profiles`;
  const { data } = await ctx.orgClient.get<InstalledProfile>(path);
  const leaf = data.x5Chain?.[0];
  let pem = typeof leaf === 'string' ? leaf : leaf?.pemEncodedCertificate;
  if (typeof leaf === 'object' && leaf.storedCertificateId) {
    const stored = await ctx.orgClient.get(`/v1/${encodeURIComponent(leaf.storedCertificateId)}/x509-store-api/certificates`);
    pem = extractCertificatePem(stored.data);
  }
  const differences: string[] = [];
  if (data.credentialConfigurationId !== expected.credentialConfigurationId) differences.push('credentialConfigurationId');
  if (data.issuerKeyId !== expected.issuerKeyId) differences.push('issuerKeyId');
  if (!pem || certificatePemToDerBase64(pem) !== certificatePemToDerBase64(expected.leaf)) differences.push('x5Chain signer');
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
