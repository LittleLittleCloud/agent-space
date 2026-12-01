import * as z from "zod/v4";

import { SOURCE_IDS } from "./guide/sources";

export const WEIGHT_UNITS = ["g", "kg", "lb", "oz"] as const;
export const BILIRUBIN_UNITS = ["mg/dL", "umol/L"] as const;
export const LENGTH_UNITS = ["cm", "in"] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];
export type BilirubinUnit = (typeof BILIRUBIN_UNITS)[number];
export type LengthUnit = (typeof LENGTH_UNITS)[number];

/** Settings of a feeding space, stored as JSON on the platform's space row. */
export const feedingSettings = z.object({
  babyName: z.string().trim().max(40).optional(),
  birthDate: z.iso.date().optional(),
  birthTime: z.iso.time({ precision: -1 }).optional(),
  birthWeightG: z.number().min(200).max(10_000).optional(),
  /** Due date; when the baby came 3+ weeks early, the growth guide uses corrected age. */
  dueDate: z.iso.date().optional(),
  volumeUnit: z.enum(["ml", "oz"]).default("ml"),
  weightUnit: z.enum(WEIGHT_UNITS).default("g"),
  lengthUnit: z.enum(LENGTH_UNITS).default("cm"),
  bilirubinUnit: z.enum(BILIRUBIN_UNITS).default("mg/dL"),
  /** Growth guide (milestones, to-dos, reminders). */
  guideEnabled: z.boolean().default(true),
  /** Which sources the guide shows; an item appears when at least one of its sources is on. */
  guideSources: z.array(z.enum(SOURCE_IDS)).min(1).default([...SOURCE_IDS]),
  /** Whether the trends page shows time spent outdoors. */
  showOutdoorTime: z.boolean().default(true),
});
export type FeedingSettings = z.infer<typeof feedingSettings>;
