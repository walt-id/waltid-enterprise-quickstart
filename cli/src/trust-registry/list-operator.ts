/**
 * A trust list operator for the trust flows: its key, its certificate, and the lists it signs.
 */
import { generateKeyPairSync, KeyObject, sign } from 'crypto';
import { CommandContext } from '../context.js';
import { RESOURCES } from '../config.js';
import {
  certificatePemToDerBase64,
  certificateValidityWindow,
  createGeneratedCertificate,
  isoSubjectDn,
  kmsKeyRef,
} from '../commands/setup/keys.js';

/** The trust list operator: signs lists as compact JWS (ES256, x5c). */
export interface ListSigner {
  privateKey: KeyObject;
  certificatePem: string;
}

/**
 * The list operator's key is generated here and imported into the KMS, so the X.509 service can issue
 * its certificate while this flow signs lists locally.
 */
export async function createListSigner(ctx: CommandContext, run: string): Promise<ListSigner> {
  const step = ctx.nextStep();
  ctx.log('Create the trust list operator signing key and certificate', 'SETUP');
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyId = `${run}-list-operator-key`;
  await ctx.orgClient.post(
    `/v1/${ctx.tenantPath}.${RESOURCES.kms}.${keyId}/kms-service-api/keys/import/jwk`,
    privateKey.export({ format: 'jwk' })
  );
  const certificatePem = await createGeneratedCertificate(
    ctx,
    `${run}-list-operator-cert`,
    {
      selfSigned: true,
      issuerKeyRef: kmsKeyRef(ctx, keyId),
      subjectKeyRef: kmsKeyRef(ctx, keyId),
      subjectDn: isoSubjectDn({ country: 'AT', commonName: 'Demo Trust List Operator', organizationName: 'Demo Supervisory Body' }),
      ...certificateValidityWindow(365),
      basicConstraintsCa: false,
      keyUsage: ['digitalSignature'],
    },
    'list-operator-cert',
    step
  );
  console.log('   [OK] Trust list operator certificate created');
  return { privateKey, certificatePem };
}

export function signList(signer: ListSigner, payload: object): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'ES256', x5c: [certificatePemToDerBase64(signer.certificatePem)] })}.${encode(payload)}`;
  const signature = sign('sha256', Buffer.from(input), { key: signer.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
}
