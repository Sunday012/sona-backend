import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

const topic = z.enum([
  'Depression',
  'Anxiety',
  'Stress',
  'Academic pressure',
  'Burnout',
  'Peer pressure',
  'Addiction',
  'Grief and loss',
  'Relationship difficulties',
  'Family issues',
  'Loneliness',
  'Low self-esteem',
  'Anger management',
  'Emotional difficulties',
  'Career or life uncertainty',
  'Trauma and difficult experiences',
  'Sleep-related concerns',
  'Personal development',
  'Spiritual or faith-related struggles',
  'Other',
]);

const multiAnswer = (choice: z.ZodType<string>, limit: number) =>
  z
    .array(choice)
    .max(limit)
    .transform((values) => [...new Set(values)]);

const preferences = z.strictObject({
  gender: z.enum(['Man', 'Woman', 'Non-binary', 'Prefer not to say']).optional(),
  relationship: z
    .enum(['Single', 'In a relationship', 'Married', 'Separated or divorced', 'Widowed'])
    .optional(),
  religion: z
    .enum([
      'Christianity',
      'Islam',
      'Traditional or Indigenous beliefs',
      'Another religion',
      'Spiritual but not religious',
      'Not religious',
      'Prefer not to say',
    ])
    .optional(),
  faithMatch: z
    .enum([
      'Very important: I’d prefer someone who shares my beliefs',
      'Important: I’d like someone who respects and understands my beliefs',
      'Somewhat important: I’d appreciate cultural or religious awareness',
      'Not important: I’m comfortable speaking with anyone',
      'I’m not sure',
    ])
    .optional(),
  countryCode: z.enum(['NG', 'GH', 'KE', 'ZA', 'GB', 'US']).optional(),
  languages: multiAnswer(
    z.enum(['English', 'Igbo', 'Yoruba', 'Hausa', 'Arabic', 'Another language']),
    6,
  ).optional(),
  professionalPreference: z.enum(['Male', 'Female', 'No preference', 'Not sure yet']).optional(),
  sessionFormat: z
    .enum([
      'Text-based sessions',
      'Audio calls',
      'Video calls',
      'Face-to-face sessions, where available',
      'No preference',
    ])
    .optional(),
  faithSessions: z
    .enum([
      'Yes, I’d appreciate that',
      'No, I’d prefer a professional approach without religious guidance',
      'It depends on the situation',
      'Not sure yet',
    ])
    .optional(),
  availability: multiAnswer(
    z.enum(['Morning', 'Afternoon', 'Evening', 'Weekends', 'Flexible']),
    5,
  ).optional(),
  concernDuration: z
    .enum([
      'Recently',
      'A few weeks',
      'A few months',
      'Six months or longer',
      'It comes and goes',
      'I’m not sure',
    ])
    .optional(),
  priorSupport: z
    .enum([
      'Yes, and it was helpful',
      'Yes, but it wasn’t a good experience',
      'Yes, but I didn’t continue',
      'No, this would be my first time',
      'Prefer not to say',
    ])
    .optional(),
});

export const patientOnboarding = z.strictObject({
  ageRange: z.enum(['18–24', '25–34', '35–44', '45–54', '55+']),
  supportGoals: multiAnswer(topic, 20),
  preferences,
  story: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((value) => value || undefined),
});

export type PatientOnboarding = z.infer<typeof patientOnboarding>;

export function parsePatientOnboarding(value: unknown): PatientOnboarding {
  const result = patientOnboarding.safeParse(value);
  if (!result.success) {
    // Validation issues can contain sensitive untrusted input. Never serialize them to logs or responses.
    throw new BadRequestException('Invalid onboarding answers');
  }
  return result.data;
}

export function preferredCommunication(format: PatientOnboarding['preferences']['sessionFormat']) {
  switch (format) {
    case 'Text-based sessions':
      return 'CHAT';
    case 'Audio calls':
      return 'AUDIO';
    case 'Video calls':
      return 'VIDEO';
    default:
      return null;
  }
}

export function latestAdultBirthDate(now = new Date()) {
  const year = now.getUTCFullYear() - 18;
  const month = now.getUTCMonth();
  const day = Math.min(now.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day, 23, 59, 59, 999));
}
