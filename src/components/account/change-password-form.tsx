"use client";

import { useActionState, useState } from "react";
import { changePasswordAction, type AccountFormState } from "@/lib/account-actions";

const initialState: AccountFormState = {};

const inputClass = "field";

export function ChangePasswordForm() {
  const [state, formAction, pending] = useActionState(changePasswordAction, initialState);
  const [visible, setVisible] = useState(false);

  return (
    <form action={formAction} className="mt-7 flex max-w-[520px] flex-col gap-5">
      <div className="flex flex-col gap-2">
        <label htmlFor="currentPassword" className="label">
          Current password
        </label>
        <input
          id="currentPassword"
          name="currentPassword"
          type={visible ? "text" : "password"}
          autoComplete="current-password"
          required
          className={inputClass}
          placeholder="Enter your current password"
        />
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor="newPassword" className="label">
          New password
        </label>
        <input
          id="newPassword"
          name="newPassword"
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={72}
          className={inputClass}
          placeholder="At least 8 characters"
        />
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor="confirmPassword" className="label">
          Confirm new password
        </label>
        <input
          id="confirmPassword"
          name="confirmPassword"
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={72}
          className={inputClass}
          placeholder="Repeat the new password"
        />
      </div>

      <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm text-[#5C6070]">
        <input
          type="checkbox"
          checked={visible}
          onChange={(event) => setVisible(event.target.checked)}
          className="h-4 w-4 rounded accent-[#0E0F13]"
        />
        Show passwords
      </label>

      {state.error ? (
        <p
          role="alert"
          className="rounded-xl border border-[#F2C5C0] bg-[#FDE8E6] px-3.5 py-2.5 text-sm text-[#B42318]"
        >
          {state.error}
        </p>
      ) : null}

      {state.ok ? (
        <p
          role="status"
          className="rounded-xl border border-[#D7E8A8] bg-[#F4FADF] px-3.5 py-2.5 text-sm text-[#3F5A00]"
        >
          Password updated. Use the new password next time you sign in.
        </p>
      ) : null}

      <button type="submit" disabled={pending} className="btn btn-dark btn-lg w-fit">
        {pending ? "Updating..." : "Update password"}
      </button>
    </form>
  );
}
