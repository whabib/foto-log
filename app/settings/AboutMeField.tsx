"use client";

import { useMemo } from "react";
import { renderAboutMe, renderBio } from "@/lib/about-text";
import { ABOUT_ME_MAX, type AboutMode, graphemeCount } from "@/lib/member-profile";

/**
 * The About Me on the Profile page. Members whose account has a profile bio
 * (Bluesky, say) choose between it, their own text and nothing; members on
 * pds.foto-log.com just write their own.
 */
export default function AboutMeField({
  mode,
  text,
  bio,
  bioName,
  onModeChange,
  onTextChange,
  error,
}: {
  mode: AboutMode;
  text: string;
  /** The profile's bio, if it has one. */
  bio: string | null;
  /** What the bio is called, e.g. "Bluesky bio"; null when the account gets no fallback. */
  bioName: string | null;
  onModeChange: (mode: AboutMode) => void;
  onTextChange: (text: string) => void;
  error?: string;
}) {
  const writing = bioName === null || mode === "custom";
  const count = graphemeCount(text);
  const preview = useMemo(() => (writing && text.trim() ? renderAboutMe(text) : null), [writing, text]);
  const bioHtml = useMemo(() => (bio ? renderBio(bio) : null), [bio]);

  return (
    <fieldset className="field about-me-setting">
      <legend>
        About Me <span className="optional">(optional)</span>
      </legend>
      <p className="hint">Shown when someone clicks your name on your page.</p>
      <input type="hidden" name="aboutMode" value={mode} />
      {bioName !== null && (
        <div className="about-me-modes">
          <label className="check">
            <input type="radio" name="aboutModeChoice" checked={mode === "bio"} onChange={() => onModeChange("bio")} />
            Use my {bioName}
          </label>
          {mode === "bio" &&
            (bioHtml ? (
              <div className="about-text about-me-bio" dangerouslySetInnerHTML={{ __html: bioHtml }} />
            ) : (
              <p className="hint about-me-bio">Your {bioName} is empty, so nothing will show.</p>
            ))}
          <label className="check">
            <input
              type="radio"
              name="aboutModeChoice"
              checked={mode === "custom"}
              onChange={() => onModeChange("custom")}
            />
            Write my own
          </label>
          <label className="check">
            <input
              type="radio"
              name="aboutModeChoice"
              checked={mode === "hidden"}
              onChange={() => onModeChange("hidden")}
            />
            Don&rsquo;t show anything
          </label>
        </div>
      )}
      {writing && (
        <>
          <label htmlFor="aboutMe" className="sr-only">
            About Me
          </label>
          <textarea
            id="aboutMe"
            name="aboutMe"
            rows={6}
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
            aria-invalid={Boolean(error) || count > ABOUT_ME_MAX}
            aria-describedby="aboutMe-hint"
          />
          <p className="hint" id="aboutMe-hint">
            You can use Markdown for **bold**, _italics_ and lists. Web addresses become links. HTML isn&rsquo;t
            allowed and shows as typed.{" "}
            <span className={count > ABOUT_ME_MAX ? "field-error" : undefined}>
              {count.toLocaleString()}/{ABOUT_ME_MAX.toLocaleString()}
            </span>
          </p>
          {preview && (
            <div className="about-me-preview">
              <span className="label">Preview</span>
              <div className="about-text" dangerouslySetInnerHTML={{ __html: preview }} />
            </div>
          )}
        </>
      )}
      {error && <p className="field-error">{error}</p>}
    </fieldset>
  );
}
