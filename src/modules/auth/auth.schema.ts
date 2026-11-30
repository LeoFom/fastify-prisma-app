import { z } from 'zod'

// Reuse this rule when password reset is implemented. Login keeps accepting legacy passwords.
export const newPasswordSchema = z
  .string()
  .min(12)
  .max(72)
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password is too long')
  .refine((value) => value.trim().length > 0, 'Password cannot be blank')

export const registerSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    password: newPasswordSchema,
  })
  .strict()

export const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(1).max(1024),
  })
  .strict()
