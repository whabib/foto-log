"use client";

import { useRef } from "react";
import CdnImg from "@/app/components/CdnImg";

/**
 * The member's name above Recent Photos, as a button that opens their About
 * Me (or their profile's bio) in a popup. `html` is already made safe by
 * lib/about-text.
 */
export default function AboutPopup({
  name,
  avatar,
  html,
  source,
}: {
  name: string;
  avatar: string | null;
  html: string;
  source: "foto-log" | "bio";
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className="link-button member-name-button"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        {name}
      </button>
      <dialog
        ref={dialog}
        className="about-popup"
        aria-labelledby="about-popup-title"
        onClick={(e) => {
          // A click on the backdrop closes it.
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <div className="about-popup-head">
          {avatar ? (
            <CdnImg className="avatar" src={avatar} alt="" width={50} height={50} />
          ) : (
            <div className="avatar avatar-empty" aria-hidden="true" />
          )}
          <h2 id="about-popup-title">{name}</h2>
        </div>
        <h3 className="about-popup-label">{source === "foto-log" ? "About Me" : "Bio"}</h3>
        <div className="about-text" dangerouslySetInnerHTML={{ __html: html }} />
        <div className="dialog-actions">
          <button type="button" onClick={() => dialog.current?.close()} autoFocus>
            Close
          </button>
        </div>
      </dialog>
    </>
  );
}
