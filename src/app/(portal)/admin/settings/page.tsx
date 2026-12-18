import { requireAdmin } from "@/lib/auth";
import { saveSurveySetting } from "@/lib/actions/admin";
import { autoSurveysSetting, surveysDisabledByEnv } from "@/lib/settings";
import { SettingSwitch } from "@/components/admin/forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { APP_NAME, shortDate } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: `Settings · ${APP_NAME}` };

export default async function SettingsPage() {
  await requireAdmin();
  const surveys = await autoSurveysSetting();
  const envOff = surveysDisabledByEnv();

  return (
    <div className="max-w-2xl p-6">
      <h1 className="mb-5 text-base font-semibold">Settings</h1>
      <Card>
        <CardHeader>
          <CardTitle>Feedback surveys</CardTitle>
          <CardDescription>
            When a ticket is solved (by an agent, in bulk, or by auto-solve after 7 days pending), email the
            requester a 👍/👎 survey. Tickets we never replied to, internal senders and repeat solves are skipped.
            Turned off, surveys are only sent from a ticket&rsquo;s ⋯ menu → Send survey.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <SettingSwitch
            action={saveSurveySetting}
            defaultChecked={surveys.enabled && !envOff}
            disabled={envOff}
            label="Send surveys automatically when tickets are solved"
          />
          {envOff ? (
            <p className="text-xs text-[var(--muted-foreground)]">
              Off because <code>CSAT_DISABLED=1</code> is set on the server. Remove it to use this switch.
            </p>
          ) : (
            surveys.updatedAt && (
              <p className="text-xs text-[var(--muted-foreground)]">
                Last changed {shortDate(surveys.updatedAt)}
                {surveys.updatedBy ? ` by ${surveys.updatedBy}` : ""}.
              </p>
            )
          )}
        </CardContent>
      </Card>
    </div>
  );
}
