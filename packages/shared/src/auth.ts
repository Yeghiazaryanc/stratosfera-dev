import { z } from 'zod';
import { LanguageCodeSchema } from './common';
import { MemberRoleSchema } from './rbac';
import { WorkspaceSchema } from './workspace';

export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address' }).max(254));

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const NewPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, { error: `Use at least ${String(PASSWORD_MIN_LENGTH)} characters` })
  .max(PASSWORD_MAX_LENGTH)
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), {
    error: 'Use at least one letter and one number',
  });

export const RegisterRequestSchema = z.object({
  workspaceName: z.string().trim().min(2, { error: 'Workspace name is too short' }).max(80),
  fullName: z.string().trim().min(1, { error: 'Enter your name' }).max(120),
  email: EmailSchema,
  password: NewPasswordSchema,
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;
export type RegisterFormValues = z.input<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, { error: 'Enter your password' }).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type LoginFormValues = z.input<typeof LoginRequestSchema>;

/** Lifetime of an emailed password reset link. */
export const PASSWORD_RESET_TOKEN_TTL_SECONDS = 30 * 60;
export const PASSWORD_RESET_TOKEN_MIN_LENGTH = 32;
export const PASSWORD_RESET_TOKEN_MAX_LENGTH = 256;

/** `EmailSchema` trims + lowercases BEFORE the email check (so padded input is accepted). */
export const ForgotPasswordInputSchema = z.object({ email: EmailSchema });
export type ForgotPasswordInput = z.infer<typeof ForgotPasswordInputSchema>;
export type ForgotPasswordFormValues = z.input<typeof ForgotPasswordInputSchema>;

export const ResetPasswordInputSchema = z.object({
  token: z.string().min(PASSWORD_RESET_TOKEN_MIN_LENGTH).max(PASSWORD_RESET_TOKEN_MAX_LENGTH),
  password: NewPasswordSchema,
});
export type ResetPasswordInput = z.infer<typeof ResetPasswordInputSchema>;

/** Generic body for both password reset endpoints (never reveals account existence). */
export const PasswordResetResponseSchema = z.object({ message: z.string() });
export type PasswordResetResponse = z.infer<typeof PasswordResetResponseSchema>;

/** BullMQ queue: token issuance + reset email happen off the request path. */
export const PASSWORD_RESET_QUEUE = 'password-reset';
export const PASSWORD_RESET_MAX_ATTEMPTS = 3;

export const PasswordResetJobPayloadSchema = z.object({
  /** `null` when the email matched no active user: the worker does nothing. */
  userId: z.uuid().nullable(),
  /** Requester's UI locale (from the locale cookie), when it maps to an email locale. */
  locale: LanguageCodeSchema.nullable(),
  correlationId: z.string().min(1).max(128),
});
export type PasswordResetJobPayload = z.infer<typeof PasswordResetJobPayloadSchema>;

/** Cookie holding the web UI locale (shared so the API can localize auth emails). */
export const UI_LOCALE_COOKIE = 'stratosfera-locale';

export const SessionUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  fullName: z.string(),
});

export const MeResponseSchema = z.object({
  user: SessionUserSchema,
  tenant: WorkspaceSchema,
  role: MemberRoleSchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const AUTH_COOKIE = {
  ACCESS: 'stratosfera_at',
  REFRESH: 'stratosfera_rt',
} as const;

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
