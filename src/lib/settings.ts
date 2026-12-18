import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agents, appSettings } from "@/db/schema";

/*
 * Team-wide settings from Admin → Settings. A setting with no row has its
 * default, so a fresh install behaves as before the setting existed.
 */

/** Automatic feedback surveys when tickets are solved. On by default. */
export const AUTO_SURVEYS = "auto_surveys";

/** CSAT_DISABLED=1 in the environment turns automatic surveys off whatever the setting says. */
export function surveysDisabledByEnv() {
  return process.env.CSAT_DISABLED === "1";
}

export async function autoSurveysSetting() {
  const [row] = await db
    .select({ value: appSettings.value, updatedAt: appSettings.updatedAt, by: agents.name })
    .from(appSettings)
    .leftJoin(agents, eq(agents.id, appSettings.updatedBy))
    .where(eq(appSettings.key, AUTO_SURVEYS))
    .limit(1);
  return {
    enabled: row ? row.value !== false : true,
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.by ?? null,
  };
}

/** Whether solving a ticket should email its requester a survey. */
export async function autoSurveysOn() {
  if (surveysDisabledByEnv()) return false;
  return (await autoSurveysSetting()).enabled;
}

export async function setAutoSurveys(enabled: boolean, agentId: string) {
  await db
    .insert(appSettings)
    .values({ key: AUTO_SURVEYS, value: enabled, updatedBy: agentId })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: enabled, updatedBy: agentId, updatedAt: new Date() },
    });
}
