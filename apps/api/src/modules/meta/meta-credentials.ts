import type { Prisma } from '@stratosfera/db';
import type { MetaChannelType } from '@stratosfera/shared';
import { z } from 'zod';
import type { TokenCipher } from '../../lib/token-crypto';

type Tx = Prisma.TransactionClient;

/** Plaintext shape of a Meta `channel_connections.encrypted_credentials` blob (AES-256-GCM). */
const MetaCredentialsSchema = z.object({
  accessToken: z.string().min(1),
  expiresAt: z.iso.datetime().nullable(),
});
export type MetaCredentials = z.infer<typeof MetaCredentialsSchema>;

/** Non-secret connection facts kept in `channel_connections.metadata`. */
export const MetaConnectionMetadataSchema = z.object({
  wabaId: z.string().nullable().default(null),
  coexistence: z.boolean().default(false),
  displayPhoneNumber: z.string().nullable().default(null),
});
export type MetaConnectionMetadata = z.infer<typeof MetaConnectionMetadataSchema>;

export function parseMetaMetadata(value: unknown): MetaConnectionMetadata {
  const parsed = MetaConnectionMetadataSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : MetaConnectionMetadataSchema.parse({});
}

export function encryptMetaCredentials(cipher: TokenCipher, credentials: MetaCredentials): string {
  return cipher.encrypt(JSON.stringify(MetaCredentialsSchema.parse(credentials)));
}

export function decryptMetaCredentials(cipher: TokenCipher, blob: string): MetaCredentials {
  const json: unknown = JSON.parse(cipher.decrypt(blob));
  return MetaCredentialsSchema.parse(json);
}

export interface ActiveMetaConnection {
  id: string;
  channelType: MetaChannelType;
  /** WhatsApp phone number id or Instagram account id. */
  accountId: string;
  accessToken: string;
}

/**
 * The tenant's CONNECTED Meta connection of `channelType` (or a specific one),
 * with its access token decrypted. Runs inside the caller's short tenant TX;
 * the token is then used strictly outside any TX.
 */
export async function loadActiveMetaConnection(
  tx: Tx,
  cipher: TokenCipher,
  channelType: MetaChannelType,
  connectionId?: string,
): Promise<ActiveMetaConnection | null> {
  const row = await tx.channelConnection.findFirst({
    where: {
      type: channelType,
      status: 'CONNECTED',
      encryptedCredentials: { not: null },
      ...(connectionId !== undefined && { id: connectionId }),
    },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, externalAccountId: true, encryptedCredentials: true },
  });
  if (row?.encryptedCredentials === null || row === null) return null;
  const credentials = decryptMetaCredentials(cipher, row.encryptedCredentials);
  return {
    id: row.id,
    channelType,
    accountId: row.externalAccountId,
    accessToken: credentials.accessToken,
  };
}
