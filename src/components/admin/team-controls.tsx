"use client";

import { useActionState } from "react";
import {
  adminSetPasswordAction,
  saveTeamSettingsAction,
  type AdminFormState,
} from "@/lib/admin-actions";

const initialState: AdminFormState = {};

export type TeamSettings = {
  id: string;
  name: string;
  plan: string;
  status: string;
  dailyRunLimit: number | null;
  dailyApiLimit: number | null;
  allowAutomations: boolean;
  allowApi: boolean;
  allowScheduling: boolean;
  allowRecording: boolean;
};

const plans = ["FREE", "PRO", "ADMIN", "CUSTOM"];

function Feedback({ state }: { state: AdminFormState }) {
  if (state.error) {
    return (
      <p role="alert" className="rounded-xl border border-[#F2C5C0] bg-[#FDE8E6] px-3.5 py-2.5 text-sm text-[#B42318]">
        {state.error}
      </p>
    );
  }
  if (state.ok) {
    return (
      <p role="status" className="rounded-xl border border-[#D7E8A8] bg-[#F4FADF] px-3.5 py-2.5 text-sm text-[#3F5A00]">
        Saved.
      </p>
    );
  }
  return null;
}

export function TeamSettingsForm({ team }: { team: TeamSettings }) {
  const [state, formAction, pending] = useActionState(saveTeamSettingsAction, initialState);

  return (
    <form action={formAction} className="flex flex-col gap-5 px-7 py-6">
      <input type="hidden" name="teamId" value={team.id} />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <label htmlFor="team-name" className="label">
            Team name
          </label>
          <input id="team-name" name="name" defaultValue={team.name} required minLength={2} maxLength={80} className="field" />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="team-plan" className="label">
            Plan
          </label>
          <select id="team-plan" name="plan" defaultValue={team.plan} className="field">
            {plans.map((plan) => (
              <option key={plan} value={plan}>
                {plan}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="team-status" className="label">
            Account status
          </label>
          <select id="team-status" name="status" defaultValue={team.status} className="field">
            <option value="ACTIVE">ACTIVE</option>
            <option value="PAUSED">PAUSED</option>
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="team-run-limit" className="label">
            Daily run limit
          </label>
          <input
            id="team-run-limit"
            name="dailyRunLimit"
            type="number"
            min={0}
            max={100000}
            defaultValue={team.dailyRunLimit ?? ""}
            placeholder="Unlimited"
            className="field"
          />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="team-api-limit" className="label">
            Daily API limit
          </label>
          <input
            id="team-api-limit"
            name="dailyApiLimit"
            type="number"
            min={0}
            max={100000}
            defaultValue={team.dailyApiLimit ?? ""}
            placeholder="Unlimited"
            className="field"
          />
        </div>
      </div>

      <fieldset className="grid gap-3 rounded-2xl border border-[#E5E4DE] bg-[#FBFBF9] p-5 sm:grid-cols-2">
        <legend className="mono px-1 text-[11px] tracking-[0.06em] text-[#5C6070]">FEATURES</legend>
        <label className="flex items-center gap-2.5 text-sm">
          <input type="checkbox" name="allowAutomations" defaultChecked={team.allowAutomations} className="h-4 w-4 accent-[#0E0F13]" />
          Automations
        </label>
        <label className="flex items-center gap-2.5 text-sm">
          <input type="checkbox" name="allowApi" defaultChecked={team.allowApi} className="h-4 w-4 accent-[#0E0F13]" />
          API access
        </label>
        <label className="flex items-center gap-2.5 text-sm">
          <input type="checkbox" name="allowScheduling" defaultChecked={team.allowScheduling} className="h-4 w-4 accent-[#0E0F13]" />
          Cron and timers
        </label>
        <label className="flex items-center gap-2.5 text-sm">
          <input type="checkbox" name="allowRecording" defaultChecked={team.allowRecording} className="h-4 w-4 accent-[#0E0F13]" />
          Live recording
        </label>
      </fieldset>

      <Feedback state={state} />

      <button type="submit" disabled={pending} className="btn btn-dark w-fit">
        {pending ? "Saving..." : "Save settings"}
      </button>
    </form>
  );
}

export function CustomerPasswordForm({ userId }: { userId: string }) {
  const [state, formAction, pending] = useActionState(adminSetPasswordAction, initialState);

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="userId" value={userId} />
      <div className="flex flex-col gap-2">
        <label htmlFor={`new-password-${userId}`} className="label">
          Set a new password
        </label>
        <input
          id={`new-password-${userId}`}
          name="newPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={72}
          placeholder="At least 8 characters"
          className="field"
        />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor={`confirm-password-${userId}`} className="label">
          Confirm password
        </label>
        <input
          id={`confirm-password-${userId}`}
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={72}
          placeholder="Repeat the password"
          className="field"
        />
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className="btn btn-outline w-fit">
        {pending ? "Updating..." : "Update password"}
      </button>
    </form>
  );
}
