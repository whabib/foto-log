"use client";

import { useRef, useState } from "react";
import SignForm from "./SignForm";

/** The "Reply" link on a guestbook entry, which opens a form for a threaded reply. */
export default function ReplyButton({ ownerDid, rkey, entryUri }: { ownerDid: string; rkey: string; entryUri: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Closing the form removes whatever had focus; keep keyboard users here.
  const done = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <>
      <button ref={button} type="button" className="link-button entry-reply" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Cancel" : "Reply"}
      </button>
      {open && <SignForm ownerDid={ownerDid} rkey={rkey} parentUri={entryUri} onSigned={done} />}
    </>
  );
}
