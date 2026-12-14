"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { type Channel, CHANNEL_LABELS, CHANNELS, EVENT_LABELS, EVENT_TYPES } from "@/lib/notify/kinds";
import type { ChannelView } from "@/lib/notify/channels-server";
import {
  type ChannelFormState,
  confirmCodeAction,
  removeChannelAction,
  savePreferencesAction,
  sendCodeAction,
} from "./actions";

const idle: ChannelFormState = { status: "idle" };

function Message({ state }: { state: ChannelFormState }) {
  if (state.status === "idle") return null;
  return state.status === "error" ? (
    <p className="field-error" role="alert">
      {state.message}
    </p>
  ) : (
    <p className="notice-inline" role="status">
      {state.message}
    </p>
  );
}

/** The consent wording under the phone field, as shown for the carrier (A2P 10DLC) registration. */
function SmsConsent() {
  return (
    <p className="hint sms-consent">
      By adding your mobile number and confirming it, you agree to receive notification text messages from Foto-log
      at that number for the notifications you turn on below. Message frequency varies, up to 10 messages a day for
      each kind of notification. Message and data rates may apply. Reply <strong>STOP</strong> to any message to opt
      out, or <strong>HELP</strong> for help. Agreeing isn&apos;t a condition of using Foto-log. US numbers only. See
      our <Link href="/privacy">Privacy Policy</Link> and <Link href="/terms#sms-terms">Terms</Link>.
    </p>
  );
}

/** The address field and Send code button. */
function SendCodeForm({
  kind,
  initial,
  label,
  note,
}: {
  kind: Channel;
  initial: string;
  label: string;
  /** A line under the field, such as where a prefilled address came from. */
  note?: string;
}) {
  const [state, action, pending] = useActionState(sendCodeAction, idle);
  const id = `${kind}-address`;
  return (
    <form action={action} className="settings-form channel-form" noValidate>
      <input type="hidden" name="kind" value={kind} />
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <div className="name-row">
          <input
            id={id}
            name="address"
            type={kind === "email" ? "email" : "tel"}
            inputMode={kind === "email" ? "email" : "tel"}
            autoComplete={kind === "email" ? "email" : "tel-national"}
            placeholder={kind === "email" ? "you@example.com" : "(212) 555-1234"}
            defaultValue={initial}
            maxLength={kind === "email" ? 254 : 20}
            required
          />
          <button type="submit" disabled={pending}>
            {pending ? "Sending…" : "Send code"}
          </button>
        </div>
        {note && <p className="hint">{note}</p>}
        {kind === "sms" && <SmsConsent />}
        <Message state={state} />
      </div>
    </form>
  );
}

/** The code box, for a channel waiting for its code. */
function ConfirmCodeForm({ kind }: { kind: Channel }) {
  const [state, action, pending] = useActionState(confirmCodeAction, idle);
  const id = `${kind}-code`;
  return (
    <form action={action} className="settings-form channel-form" noValidate>
      <input type="hidden" name="kind" value={kind} />
      <div className="field">
        <label htmlFor={id}>Code</label>
        <div className="name-row">
          <input
            id={id}
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={7}
            placeholder="123456"
            className="code-input"
            required
          />
          <button type="submit" disabled={pending}>
            {pending ? "Checking…" : "Confirm"}
          </button>
        </div>
        <p className="hint">Codes work for 10 minutes. Only the newest one works.</p>
        <Message state={state} />
      </div>
    </form>
  );
}

function RemoveButton({ kind }: { kind: Channel }) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<ChannelFormState>(idle);
  return (
    <>
      <button
        type="button"
        className="link-button"
        disabled={pending}
        onClick={() => {
          const what = kind === "email" ? "this email address" : "this number";
          if (confirm(`Remove ${what}? Notifications sent to it will stop.`)) {
            start(async () => setState(await removeChannelAction(kind)));
          }
        }}
      >
        {pending ? "Removing…" : "Remove"}
      </button>
      <Message state={state} />
    </>
  );
}

/** One channel: not set, waiting for its code, confirmed, or stopped (STOP, bounce). */
export function ChannelSettings({
  kind,
  channel,
  suggestion,
}: {
  kind: Channel;
  channel: ChannelView | null;
  /** An address to prefill when none is set: the account's email and where it came from. */
  suggestion?: { address: string; from: string } | null;
}) {
  const [changing, setChanging] = useState(false);
  const label = kind === "email" ? "Email address" : "Mobile number (US)";
  const title = CHANNEL_LABELS[kind];

  let body: React.ReactNode;
  if (!channel) {
    body = (
      <SendCodeForm
        kind={kind}
        initial={suggestion?.address ?? ""}
        label={label}
        note={suggestion ? `From your ${suggestion.from} account. We'll send a code to confirm it.` : undefined}
      />
    );
  } else if (kind === "sms" && channel.optedOut) {
    body = (
      <>
        <p>
          <strong>{channel.address}</strong>: you replied STOP, so we won&apos;t text this number. Text{" "}
          <strong>START</strong> to Foto-log&apos;s number to turn texts back on.
        </p>
        <div className="channel-actions">
          <RemoveButton kind={kind} />
        </div>
      </>
    );
  } else if (channel.verified && !channel.disabledReason && !changing) {
    body = (
      <>
        <p>
          <span className="channel-ok" aria-hidden="true">
            ✓
          </span>{" "}
          <strong>{channel.address}</strong> is confirmed.
        </p>
        {kind === "sms" && (
          <p className="hint">Reply STOP to any message to opt out, or HELP for help. Message and data rates may apply.</p>
        )}
        <div className="channel-actions">
          <button type="button" className="link-button" onClick={() => setChanging(true)}>
            Change
          </button>
          <RemoveButton kind={kind} />
        </div>
      </>
    );
  } else {
    body = (
      <>
        {channel.disabledReason && !changing && (
          <p className="warning" role="status">
            {channel.disabledReason === "complaint"
              ? `Emails to ${channel.address} were marked as spam, so we stopped sending them.`
              : `Emails to ${channel.address} bounced, so we stopped sending them.`}{" "}
            Send a new code to start again.
          </p>
        )}
        {channel.codePending && !changing && (
          <>
            <p>
              We sent a code to <strong>{channel.address}</strong>.
            </p>
            <ConfirmCodeForm kind={kind} />
          </>
        )}
        <SendCodeForm
          kind={kind}
          initial={changing ? "" : channel.address}
          label={channel.codePending && !changing ? `Didn't get it? Send a new code` : label}
        />
        <div className="channel-actions">
          {changing && (
            <button type="button" className="link-button" onClick={() => setChanging(false)}>
              Cancel
            </button>
          )}
          <RemoveButton kind={kind} />
        </div>
      </>
    );
  }

  return (
    <div className="field channel-settings" id={`channel-${kind}`}>
      <h4>{title}</h4>
      {body}
    </div>
  );
}

/** Which notifications go where. A column is off until its channel is confirmed. */
export function PreferenceTable({ prefs, verified }: { prefs: string[]; verified: Record<Channel, boolean> }) {
  const [state, action, pending] = useActionState(savePreferencesAction, idle);
  const on = new Set(prefs);
  return (
    <form action={action} className="settings-form">
      <table className="notification-table">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Notification</span>
            </th>
            {CHANNELS.map((c) => (
              <th scope="col" key={c}>
                {CHANNEL_LABELS[c]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {EVENT_TYPES.map((event) => (
            <tr key={event}>
              <th scope="row">{EVENT_LABELS[event]}</th>
              {CHANNELS.map((c) => (
                <td key={c}>
                  <input
                    type="checkbox"
                    name="pref"
                    value={`${event}:${c}`}
                    defaultChecked={on.has(`${event}:${c}`)}
                    disabled={!verified[c]}
                    aria-label={`${EVENT_LABELS[event]} by ${CHANNEL_LABELS[c].toLowerCase()}`}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!verified.email && !verified.sms && (
        <p className="hint">Confirm an email address or mobile number above to turn these on.</p>
      )}
      <button type="submit" disabled={pending || (!verified.email && !verified.sms)}>
        {pending ? "Saving…" : "Save"}
      </button>
      <Message state={state} />
    </form>
  );
}
