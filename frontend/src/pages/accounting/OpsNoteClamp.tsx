import { useId, useLayoutEffect, useRef, useState } from 'react';
import { OpsExpenseNoteLines } from '../../features/dispatch/components/OpsExpenseNoteLines';

// 28/11 audit - GHI CHU CHI PHI OPS clamps to two lines behind the sanctioned
// measured reveal (the SIL-983/1006/1065 recipe: the cue renders only when
// the text truly overflows the clamp; 'Xem them' / 'Thu gon' restores and
// collapses the full reason). The native title stays a bonus, never the
// carrier of the value.
export function OpsNoteClamp({ notes }: { notes: readonly string[] }) {
  const [expanded, setExpanded] = useState(false);
  const [expandable, setExpandable] = useState(false);
  const textRef = useRef<HTMLDivElement | null>(null);
  const clampId = useId();
  const notesKey = notes.join(' ');
  useLayoutEffect(() => {
    setExpanded(false);
    const el = textRef.current;
    if (!el) {
      setExpandable(false);
      return;
    }
    // A line-clamp box reports its CLIPPED scrollHeight in Chrome, so
    // measure the full content height with the clamp lifted, then compare
    // against the clamped box height (the NotePreviewButton recipe).
    const prevClamp = el.style.webkitLineClamp;
    el.style.webkitLineClamp = 'unset';
    const fullHeight = el.scrollHeight;
    el.style.webkitLineClamp = prevClamp;
    setExpandable(fullHeight > el.clientHeight + 1);
  }, [notesKey]);
  return (
    <>
      <div
        id={clampId}
        ref={textRef}
        className={expanded ? undefined : 'ppc-ops-note-clamp'}
        title={notes.filter((note) => note.trim().length > 0).join(' · ') || undefined}
      >
        <OpsExpenseNoteLines notes={notes} />
      </div>
      {expandable && (
        <button
          type="button"
          className="ppc-ops-note-toggle"
          aria-expanded={expanded}
          aria-controls={clampId}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Thu gọn' : 'Xem thêm'}
        </button>
      )}
    </>
  );
}
