"use client"
import { useEffect, useState } from "react"
import { formatDuration, Locale } from "./orderPresentation"

/**
 * Time from `start` to `end`, ticking while `end` is missing. Always derived from the stored
 * timestamps, so it survives refreshes and writes nothing to the server.
 */
export default function ElapsedTime({ start, end, locale }: { start: string | null; end?: string | null; locale: Locale }) {
  const [now, setNow] = useState(() => Date.now())
  const isRunning = Boolean(start) && !end

  useEffect(() => {
    if (!isRunning) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isRunning])

  if (!start) return <span>-</span>
  const seconds = ((end ? Date.parse(end) : now) - Date.parse(start)) / 1000
  return <span className="tabular-nums">{formatDuration(seconds, locale)}</span>
}
