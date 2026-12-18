"use client";

import { useEffect, useState } from "react";

/** A time shown in the viewer's own time zone; the server's zone is only a first guess. */
export function LocalTime({ iso }: { iso: string }) {
  const format = () => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const [text, setText] = useState(format);
  useEffect(() => setText(format()), [iso]); // eslint-disable-line react-hooks/exhaustive-deps
  return <time dateTime={iso}>{text}</time>;
}
