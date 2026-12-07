import { z } from 'zod';
import { normalizeOrigin } from '../lib/origin';

/** The per-client settings an admin can edit. Deliberately short. */
const escalationEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .email('Enter valid email addresses')
  .refine((v) => !/[\s<>,;"]/.test(v), 'Enter valid email addresses');

/** What a tenant's customers are told on a hand-off until the tenant writes their own message. */
export const DEFAULT_FALLBACK_MESSAGE = "I couldn't find this in our help documentation, so I'm passing you to our team.";

export const tenantConfigInput = z.object({
  tone: z.string().trim().min(1).max(500),
  instructions: z.string().trim().max(4000).default(''),
  /** What the business does and publishes, in plain words. Used to judge what is in scope. */
  businessDescription: z.string().trim().max(1000).default(''),
  language: z.string().trim().min(2).max(10).default('en'),
  alwaysEscalate: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
  /** Who at the client is emailed when a chat is handed to a human. */
  escalationEmails: z.array(escalationEmail).max(10).default([]),
  coverageThreshold: z.number().min(0).max(1).default(0.35),
  confidenceThreshold: z.number().min(0).max(1).default(0.7),
  fallbackMessage: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .default(DEFAULT_FALLBACK_MESSAGE),
});
export type TenantConfigInput = z.infer<typeof tenantConfigInput>;

export const createTenantInput = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase letters, numbers and single hyphens only'),
  config: tenantConfigInput,
});
export type CreateTenantInput = z.infer<typeof createTenantInput>;

const origins = z
  .array(
    z.string().transform((v, ctx) => {
      const n = normalizeOrigin(v);
      if (!n) ctx.addIssue({ code: 'custom', message: `"${v}" is not a valid origin. Use https://example.com or https://*.example.com` });
      return n ?? v;
    }),
  )
  .max(20);

export const createApiKeyInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['publishable', 'secret']).default('secret'),
    allowedOrigins: origins.default([]),
    rateLimitPerMin: z.number().int().min(1).max(10_000).optional(),
    dailyMessageCap: z.number().int().min(1).max(1_000_000).optional(),
  })
  .refine((v) => v.kind === 'secret' || v.allowedOrigins.length > 0, {
    message: 'A publishable key needs at least one allowed origin',
    path: ['allowedOrigins'],
  });
export type CreateApiKeyInput = z.infer<typeof createApiKeyInput>;

export const updateApiKeyInput = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  allowedOrigins: origins.optional(),
  rateLimitPerMin: z.number().int().min(1).max(10_000).optional(),
  dailyMessageCap: z.number().int().min(1).max(1_000_000).optional(),
});
export type UpdateApiKeyInput = z.infer<typeof updateApiKeyInput>;

export const LAUNCHER_ICONS = ['chat', 'headset', 'sparkle', 'help', 'bot', 'message'] as const;

/** How the embeddable widget looks. Colours are validated as hex so they can be injected into CSS safely. */
export const widgetConfigInput = z.object({
  title: z.string().trim().min(1).max(60).default('Support'),
  subtitle: z.string().trim().max(100).default(''),
  greeting: z.string().trim().min(1).max(500).default('Hi! How can I help you today?'),
  placeholder: z.string().trim().min(1).max(80).default('Type your question…'),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex colour like #0b7a68').default('#0b7a68'),
  position: z.enum(['right', 'left']).default('right'),
  theme: z.enum(['light', 'dark', 'auto']).default('auto'),
  suggestedQuestions: z.array(z.string().trim().min(1).max(120)).max(4).default([]),
  showBranding: z.boolean().default(true),
  launcherLabel: z.string().trim().max(40).default(''),
  launcherIcon: z.enum(LAUNCHER_ICONS).default('chat'),
});
export type WidgetConfigInput = z.infer<typeof widgetConfigInput>;
