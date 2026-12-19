const ENTERTAINMENT_NOISE_PATTERNS = [
  /\byoutube\b/i,
  /youtu\.be/i,
  /\bnetflix\b/i,
  /\bspotify\b/i,
  /\btwitch\b/i,
  /\bprime video\b/i,
  /disney\+/i,
  /\bwhatsapp\b/i,
  /\btiktok\b/i,
  /\binstagram\b/i,
]

const DURATION_SUFFIX_PATTERN = /\(\s*(?:\d+\s*h\s*)?(?:\d+\s*min\s*)?(?:\d+\s*s\s*)\)/gi

export function isEntertainmentNoiseText(text: string): boolean {
  const trimmed = text.trim()

  if (trimmed.length === 0) {
    return false
  }

  return ENTERTAINMENT_NOISE_PATTERNS.some((pattern) => pattern.test(trimmed))
}

export function stripDurationAnnotations(text: string): string {
  return text.replace(DURATION_SUFFIX_PATTERN, ' ').replace(/\s+/g, ' ').trim()
}
