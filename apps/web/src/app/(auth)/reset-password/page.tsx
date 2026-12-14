import { ResetPasswordInputSchema } from '@stratosfera/shared';
import type { Metadata } from 'next';
import { InvalidResetLink, ResetPasswordForm } from '@/components/auth/reset-password-form';

export const metadata: Metadata = {
  title: 'Reset password',
  // The single-use token is in the URL: never leak it through the Referer header.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

/** Length bounds from the shared schema + the base64url alphabet the API issues. */
const ResetTokenSchema = ResetPasswordInputSchema.shape.token.regex(/^[A-Za-z0-9_-]+$/);

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await searchParams;
  const parsed = ResetTokenSchema.safeParse(token);
  return parsed.success ? <ResetPasswordForm token={parsed.data} /> : <InvalidResetLink />;
}
