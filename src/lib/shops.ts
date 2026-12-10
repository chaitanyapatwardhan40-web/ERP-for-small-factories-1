import type { ChecklistItem } from "@/lib/db/schema/quality";
import type { BusinessType } from "@/lib/modes";

type Center = { code: string; name: string; hourlyRate: number; capacityHoursPerDay: number };
type Plan = { name: string; stage: "in_process" | "final"; sampleSize: number; checklist: ChecklistItem[] };

/**
 * What a new shop starts with, by the kind of shop it said it is: work centers
 * with starting rates it is asked to check (the setup checklist on Today), a
 * place for work sent out to vendors, and its first inspection plans. Quotes,
 * job estimates and job costs use these rates, so they come first.
 */
export type ShopProfile = { centers: Center[]; outside: string; plans: Plan[] };

const center = (code: string, name: string, hourlyRate: number): Center => ({ code, name, hourlyRate, capacityHoursPerDay: 8 });
const OUT = center("OUT", "Outside processing", 0);
const check = (name: string, type: ChecklistItem["type"] = "visual"): ChecklistItem => ({ name, type });

const PROFILES: Record<"machining" | "fabrication" | "molding" | "assembly" | "other", ShopProfile> = {
  machining: {
    centers: [center("SAW", "Saw", 55), center("MILL", "CNC mill", 95), center("LATHE", "CNC lathe", 90), center("DEBURR", "Deburr and finish", 45), center("INSP", "Inspection", 65), OUT],
    outside: "Anodizing, heat treat, plating",
    plans: [
      { name: "First article", stage: "in_process", sampleSize: 1, checklist: [check("Critical dimensions per drawing", "measurement"), check("Threads gauged"), check("Surface finish")] },
      { name: "Final inspection", stage: "final", sampleSize: 1, checklist: [check("Dimensions per drawing", "measurement"), check("Burrs and sharp edges"), check("Quantity and part marking"), check("Material and outside certs on file", "document")] },
    ],
  },
  fabrication: {
    centers: [center("LASER", "Laser", 125), center("SHEAR", "Shear and saw", 55), center("BRAKE", "Press brake", 80), center("WELD", "Welding", 75), center("FINISH", "Grind and finish", 50), center("INSP", "Inspection", 65), OUT],
    outside: "Powder coat, galvanizing, painting",
    plans: [
      { name: "First article", stage: "in_process", sampleSize: 1, checklist: [check("Flat pattern and bends per drawing", "measurement"), check("Hole sizes and positions", "measurement")] },
      { name: "Final inspection", stage: "final", sampleSize: 1, checklist: [check("Dimensions and flatness", "measurement"), check("Weld quality"), check("Finish and coating"), check("Quantity and marking")] },
    ],
  },
  molding: {
    centers: [center("PRESS", "Molding press", 70), center("TRIM", "Trim and deburr", 40), center("ASM", "Assembly", 45), center("INSP", "Inspection", 55), OUT],
    outside: "Pad printing, plating, tool repair",
    plans: [
      { name: "First shot", stage: "in_process", sampleSize: 3, checklist: [check("Dimensions per drawing", "measurement"), check("Short shots, flash and sink")] },
      { name: "Final inspection", stage: "final", sampleSize: 5, checklist: [check("Dimensions", "measurement"), check("Cosmetic defects"), check("Quantity and packaging"), check("Resin lot recorded", "document")] },
    ],
  },
  assembly: {
    centers: [center("KIT", "Kitting", 40), center("ASM", "Assembly", 45), center("WIRE", "Wire and cable", 50), center("TEST", "Test", 60), center("PACK", "Pack and label", 35), center("INSP", "Inspection", 55), OUT],
    outside: "Conformal coating, potting, board assembly",
    plans: [
      { name: "First article", stage: "in_process", sampleSize: 1, checklist: [check("Build matches the BOM revision", "document"), check("Workmanship")] },
      { name: "Final inspection", stage: "final", sampleSize: 1, checklist: [check("Functional test passed"), check("Workmanship"), check("Labels and serial numbers"), check("Paperwork with the shipment", "document")] },
    ],
  },
  other: {
    centers: [center("ASM", "Assembly", 45), center("INSP", "Inspection", 55), OUT],
    outside: "Plating, coating, heat treat",
    plans: [{ name: "Final inspection", stage: "final", sampleSize: 1, checklist: [check("Matches the drawing or order"), check("Quantity and marking")] }],
  },
};

/** The starting set for a kind of shop. Companies of the older trades get the one Assembly center they always had. */
export function shopProfile(type: BusinessType | undefined): ShopProfile {
  if (type && type in PROFILES) return PROFILES[type as keyof typeof PROFILES];
  return { centers: [center("ASM", "Assembly", 45)], outside: "", plans: [] };
}
