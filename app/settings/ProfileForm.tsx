"use client";

import { useRouter } from "next/navigation";
import { startTransition, useActionState, useState } from "react";
import { reauthorize } from "@/app/login/actions";
import { regionLabel, regionOptions } from "@/lib/geo";
import type { AboutMode } from "@/lib/member-profile";
import AboutMeField from "./AboutMeField";
import { type SaveState, saveSettings } from "./actions";
import FotologNameField from "./FotologNameField";
import { type ImageError, NO_CHANGE, type PendingImage, saveImageChange } from "./MemberImageField";
import ProfilePhotoField from "./ProfilePhotoField";
import { useLeaveWarning } from "./useLeaveWarning";

type Values = { country: string; region: string; locality: string };

type About = { mode: AboutMode; text: string };

/**
 * The member's profile photo and About Me, and what they fall back on: the
 * profile's avatar and bio. Undefined if they couldn't be loaded.
 */
export type ProfileExtras = {
  /** The saved foto-log photo's URL, if any. */
  avatar: string | null;
  about: About;
  /** The profile's avatar and bio; null for accounts with no fallbacks (on pds.foto-log.com). */
  fallback: { avatar: string | null; bio: string | null; name: string } | null;
};

/** The Profile page's form: the member's name, photo, About Me and where they are. */
export default function ProfileForm({
  initial,
  countries,
  identity,
  extras,
  next,
}: {
  initial: Values;
  countries: { code: string; name: string }[];
  /** The member's Fotolog name and handle (and what to call it), and which one they're shown by. */
  identity: { name: string | null; handle: string | null; handleKind: string; primary: "fotolog" | "bluesky" };
  extras?: ProfileExtras;
  /** Where a successful save takes the member (only after first sign-up); otherwise they stay. */
  next?: string;
}) {
  const [values, setValues] = useState<Values>(initial);
  const [saved, setSaved] = useState<Values>(initial);
  const [primary, setPrimary] = useState(identity.primary);
  // Setting a name makes it primary; follow the saved choice when it changes.
  const [savedPrimary, setSavedPrimary] = useState(identity.primary);
  if (savedPrimary !== identity.primary) {
    setSavedPrimary(identity.primary);
    setPrimary(identity.primary);
  }
  const router = useRouter();
  // The photo waits here until Save, like the rest of the form.
  const [photo, setPhoto] = useState<PendingImage>(NO_CHANGE);
  const [photoError, setPhotoError] = useState<ImageError | null>(null);
  const savedAbout = extras?.about ?? null;
  const [about, setAbout] = useState<About | null>(savedAbout);
  const [lastAbout, setLastAbout] = useState<About | null>(savedAbout);
  // After a save the page sends the new saved About Me; start from it.
  if (savedAbout && (savedAbout.mode !== lastAbout?.mode || savedAbout.text !== lastAbout?.text)) {
    setLastAbout(savedAbout);
    setAbout(savedAbout);
  }
  const aboutChanged =
    about !== null && lastAbout !== null && (about.mode !== lastAbout.mode || (about.mode === "custom" && about.text !== lastAbout.text));
  // Shown after a save until the next edit.
  const [showSaved, setShowSaved] = useState(false);
  const [state, formAction, pending] = useActionState<SaveState, FormData>(async (prev, data) => {
    // The photo first: a save after sign-up goes on to another page.
    if (photo.kind !== "none") {
      const err = await saveImageChange("avatar", photo);
      setPhotoError(err);
      if (err) {
        setShowSaved(false);
        return { status: "error", errors: {}, message: "Your profile photo wasn't saved. See above." };
      }
      setPhoto(NO_CHANGE);
    }
    const result = await saveSettings(prev, data);
    if (result.status === "saved") {
      setSaved({ ...values });
      setSavedPrimary(primary);
      if (about) setLastAbout(about);
    }
    // Show the saved photo, even if the rest didn't save.
    if (result.status === "saved" || photo.kind !== "none") router.refresh();
    setShowSaved(result.status === "saved");
    return result;
  }, { status: "idle" });
  const set = (field: keyof Values) => (v: string) =>
    setValues((prev) => ({
      ...prev,
      [field]: v,
      // Region codes belong to one country; clear it when the country changes.
      ...(field === "country" ? { region: "" } : {}),
    }));
  const errors = state.status === "error" ? state.errors : {};
  const dirty =
    (Object.keys(values) as (keyof Values)[]).some((k) => values[k] !== saved[k]) ||
    primary !== savedPrimary ||
    photo.kind !== "none" ||
    aboutChanged;
  useLeaveWarning(dirty);

  const regions = regionOptions(values.country);
  return (
    <form
      className="settings-form"
      onSubmit={(e) => {
        // Submit via the action without React's automatic form reset, which
        // would visually reset the controlled <select>s after saving.
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => formAction(data));
      }}
      // Any edit, typed or picked, clears "saved".
      onChange={() => setShowSaved(false)}
    >
      <input type="hidden" name="section" value="profile" />
      {next && <input type="hidden" name="next" value={next} />}
      <fieldset className="settings-fields" disabled={pending}>
        <FotologNameField
          name={identity.name}
          handle={identity.handle}
          handleKind={identity.handleKind}
          primary={primary}
          onPrimaryChange={setPrimary}
          disabled={pending}
        />
        {extras && (
          <ProfilePhotoField
            current={extras.avatar}
            fallback={extras.fallback?.avatar ?? null}
            fallbackName={extras.fallback ? `${extras.fallback.name} avatar` : null}
            pending={photo}
            onChange={(v) => {
              setPhoto(v);
              setPhotoError(null);
              setShowSaved(false);
            }}
            disabled={pending}
            error={photoError}
          />
        )}
        {about && (
          <>
            {aboutChanged && <input type="hidden" name="aboutChanged" value="1" />}
            <AboutMeField
              mode={about.mode}
              text={about.text}
              bio={extras?.fallback?.bio ?? null}
              bioName={extras?.fallback ? `${extras.fallback.name} bio` : null}
              onModeChange={(mode) => setAbout((a) => (a ? { ...a, mode } : a))}
              onTextChange={(text) =>
                // With no bio to fall back on, the text alone decides: blank shows nothing.
                setAbout((a) => (a ? { mode: extras?.fallback ? a.mode : text.trim() ? "custom" : "bio", text } : a))
              }
              error={errors.aboutMe}
            />
          </>
        )}
        <fieldset className="field">
          <legend>Location</legend>
          <p className="hint">
            You can set any location you want. This is only used for display and will also allow others to find
            you when they search on these locations.
          </p>
          <label htmlFor="country">Country</label>
          <select id="country" name="country" value={values.country} onChange={(e) => set("country")(e.target.value)}>
            <option value="">Not shown</option>
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
          {errors.country && <p className="field-error">{errors.country}</p>}

          {values.country && (
            <>
              <label htmlFor="region">
                {regionLabel(values.country)}
                {!regions && <span className="optional"> (optional)</span>}
              </label>
              {regions ? (
                <select id="region" name="region" value={values.region} onChange={(e) => set("region")(e.target.value)}>
                  <option value="">Not shown</option>
                  {regions.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input id="region" name="region" type="text" value={values.region} onChange={(e) => set("region")(e.target.value)} />
              )}
              {errors.region && <p className="field-error">{errors.region}</p>}

              <label htmlFor="locality">
                City or town <span className="optional">(optional)</span>
              </label>
              <input
                id="locality"
                name="locality"
                type="text"
                value={values.locality}
                onChange={(e) => set("locality")(e.target.value)}
              />
              {errors.locality && <p className="field-error">{errors.locality}</p>}
            </>
          )}
        </fieldset>
        {state.status === "error" && state.message && (
          <p className="error" role="alert">
            {state.message}{" "}
            {state.signIn && (
              <button type="button" className="link-button" onClick={() => startTransition(() => reauthorize())}>
                Sign in again
              </button>
            )}
          </p>
        )}
        {showSaved && (
          <p className="notice-inline" role="status">
            Your changes have been saved.
          </p>
        )}
        <button type="submit">{pending ? "Saving…" : "Save"}</button>
      </fieldset>
    </form>
  );
}
