"use client";

import { useState, useTransition } from "react";
import { updateEventNotesAction } from "./actions";
import { EVENT_NOTES_MAX } from "./events";

// The expandable Notes panel under a schedule row: a textarea seeded with the
// event's saved notes and a Save button. The textarea is controlled and the
// save is a direct action call (not a <form action>) so React doesn't reset the
// box to its old value when the action resolves. Fresh notes arrive through
// revalidation; the draft already matches them, so nothing jumps.
export default function NotesPanel({
  eventId,
  eventName,
  notes,
  onClose,
}: {
  eventId: number;
  eventName: string;
  notes: string | null;
  onClose: () => void;
}) {
  const saved = notes ?? "";
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const dirty = draft.trim() !== saved.trim();
  const id = `notes-${eventId}`;

  function save() {
    setError(null);
    setJustSaved(false);
    startTransition(async () => {
      const result = await updateEventNotesAction({ eventId, notes: draft });
      if (result?.error) setError(result.error);
      else setJustSaved(true);
    });
  }

  return (
    <div className="notes-panel">
      <label htmlFor={id} className="notes-panel-head">
        Notes for <strong>{eventName}</strong>
      </label>
      <textarea
        id={id}
        className="notes-panel-input"
        value={draft}
        maxLength={EVENT_NOTES_MAX}
        placeholder="Hotel block, gate fee, field address, who's driving…"
        onChange={(e) => {
          setDraft(e.currentTarget.value);
          setJustSaved(false);
        }}
        onKeyDown={(e) => {
          // Ctrl/Cmd+Enter saves without reaching for the mouse.
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && dirty && !pending) {
            e.preventDefault();
            save();
          }
        }}
        autoFocus
      />
      <div className="notes-panel-actions">
        <button
          type="button"
          className="btn"
          onClick={save}
          disabled={!dirty || pending}
        >
          {pending ? "Saving…" : "Save notes"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          onClick={onClose}
          disabled={pending}
        >
          {dirty ? "Cancel" : "Close"}
        </button>
        <span className="notes-panel-count">
          {draft.length.toLocaleString("en-US")}/
          {EVENT_NOTES_MAX.toLocaleString("en-US")}
        </span>
        {error ? (
          <p className="error player-form-msg" role="alert">
            {error}
          </p>
        ) : justSaved && !dirty ? (
          <p className="notes-panel-saved" role="status">
            Saved
          </p>
        ) : null}
      </div>
    </div>
  );
}
